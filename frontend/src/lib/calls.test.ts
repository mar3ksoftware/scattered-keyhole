import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPeerConnection, SHARE_CHANNEL_LABEL, sendShareState } from './calls';

// Minimal RTCDataChannel stand-in: records sends and can fire events.
class FakeChannel {
  readyState = 'connecting';
  readonly sent: string[] = [];
  readonly label: string;
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(label: string) {
    this.label = label;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    this.sent.push(data);
  }

  // Test seam.
  fire(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

class FakePeerConnection {
  onicecandidate: ((event: unknown) => void) | null = null;
  ontrack: ((event: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;
  connectionState = 'new';
  readonly channels: FakeChannel[] = [];

  createDataChannel(label: string): FakeChannel {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }
}

Object.defineProperty(globalThis, 'RTCPeerConnection', {
  value: FakePeerConnection,
  configurable: true,
  writable: true,
});

function makePc(): FakePeerConnection {
  // The factory news up the (stubbed) global RTCPeerConnection.
  const pc = createPeerConnection({
    onIceCandidate: () => {},
    onTrack: () => {},
    onConnectionStateChange: () => {},
    onShareState: () => {},
    shareState: () => false,
  });
  return pc as unknown as FakePeerConnection;
}

test('the share channel is created before the first offer', () => {
  const fake = makePc();
  assert.equal(fake.channels.length, 1, 'exactly one outgoing channel per connection');
  assert.equal(fake.channels[0]?.label, SHARE_CHANNEL_LABEL);
});

test('the current share state is pushed when the channel opens', () => {
  const pc = createPeerConnection({
    onIceCandidate: () => {},
    onTrack: () => {},
    onConnectionStateChange: () => {},
    shareState: () => true,
    onShareState: () => {},
  });
  const fake = pc as unknown as FakePeerConnection;
  const channel = fake.channels[0];
  assert.ok(channel !== undefined);

  channel.readyState = 'open';
  channel.fire('open');

  assert.equal(channel.sent.length, 1);
  assert.deepEqual(JSON.parse(channel.sent[0] ?? ''), { t: 'share', v: true });
});

test('sendShareState delivers the flag and drops frames on a closed channel', () => {
  const pc = createPeerConnection({
    onIceCandidate: () => {},
    onTrack: () => {},
    onConnectionStateChange: () => {},
  });
  const fake = pc as unknown as FakePeerConnection;
  const channel = fake.channels[0];
  assert.ok(channel !== undefined);

  // Not open yet: the frame is dropped (the open handler re-sends it).
  sendShareState(pc, true);
  assert.equal(channel.sent.length, 0);

  channel.readyState = 'open';
  sendShareState(pc, true);
  sendShareState(pc, false);
  assert.deepEqual(
    channel.sent.map((raw) => JSON.parse(raw)),
    [
      { t: 'share', v: true },
      { t: 'share', v: false },
    ],
  );
});

test('incoming channels are matched by label and decoded', () => {
  const seen: boolean[] = [];
  const pc = createPeerConnection({
    onIceCandidate: () => {},
    onTrack: () => {},
    onConnectionStateChange: () => {},
    onShareState: (sharing) => seen.push(sharing),
  });
  const fake = pc as unknown as FakePeerConnection;

  // A channel with a foreign label is ignored entirely.
  fake.ondatachannel?.({ channel: new FakeChannel('something-else') });

  const incoming = new FakeChannel(SHARE_CHANNEL_LABEL);
  fake.ondatachannel?.({ channel: incoming });
  incoming.fire('message', { data: JSON.stringify({ t: 'share', v: true }) });
  incoming.fire('message', { data: JSON.stringify({ t: 'share', v: false }) });
  // Garbage never reaches the UI.
  incoming.fire('message', { data: 'not json' });
  incoming.fire('message', { data: JSON.stringify({ t: 'other', v: true }) });
  incoming.fire('message', { data: JSON.stringify({ t: 'share', v: 'yes' }) });

  assert.deepEqual(seen, [true, false]);
});
