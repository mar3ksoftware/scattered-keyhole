import { Database } from 'bun:sqlite';
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Server as Engine } from '@socket.io/bun-engine';
import pino from 'pino';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import type { LivekitConfig } from './config';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore } from './group-store';
import { KickVoteStore } from './kick-vote-store';
import { MediaAuth } from './media-auth';
import { MessageStore } from './message-store';
import { OfflineMessageStore } from './offline-message-store';
import { ProfileStore } from './profile-store';
import { RateLimiterRegistry } from './rate-limiter';
import { createServer } from './server';
import { TombstoneStore } from './tombstone-store';
import type {
  CallChatRelay,
  CallHandRelay,
  ClientToServerEvents,
  ErrorPayload,
  GroupCallChatRelay,
  GroupCallHandRelay,
  GroupCallHandStatePayload,
  GroupCallKeyRelay,
  GroupCallRosterPayload,
  GroupInfo,
  NoticePayload,
  ServerToClientEvents,
  SfuCredentialsPayload,
  UserInfo,
} from './types';
import { EVENTS } from './types';
import { UserDirectory } from './user-directory';
import { UserRegistry } from './user-registry';

type TestClient = ReturnType<typeof Client>;

function createClient(port: number) {
  return Client(`http://localhost:${port}`, {
    path: '/socket.io/',
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
    forceNew: true,
  });
}

async function connect(client: TestClient): Promise<void> {
  const promise = new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('connect timeout')), 5000);
    client.once('connect', () => {
      clearTimeout(t);
      resolve();
    });
    client.once('connect_error', (err: Error) => {
      clearTimeout(t);
      reject(err);
    });
  });
  client.connect();
  await promise;
}

function waitEvent<T>(client: TestClient, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`event "${event}" timeout`)), 5000);
    client.once(event, (data: T) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function join(
  client: TestClient,
  username: string,
): Promise<{ users: readonly UserInfo[]; groups: readonly GroupInfo[] }> {
  const usersPromise = waitEvent<readonly UserInfo[]>(client, EVENTS.SERVER.ACTIVE_USERS);
  const groupsPromise = waitEvent<readonly GroupInfo[]>(client, EVENTS.SERVER.ACTIVE_GROUPS);
  client.emit(EVENTS.CLIENT.USER_JOIN, { username });
  const [users, groups] = await Promise.all([usersPromise, groupsPromise]);
  return { users, groups };
}

async function createGroup(
  creator: TestClient,
  name: string,
  members: readonly string[],
  options?: { topology?: 'mesh' | 'sfu'; persistent?: boolean },
): Promise<GroupInfo> {
  const groupPromise = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
  creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
    name,
    members: [...members],
    ...(options?.topology !== undefined ? { topology: options.topology } : {}),
    ...(options?.persistent !== undefined ? { persistent: options.persistent } : {}),
  });
  return groupPromise;
}

type Harness = {
  readonly port: number;
  readonly messageStore: MessageStore;
  readonly stop: () => void;
};

function startHarness(livekit?: LivekitConfig): Harness {
  const io = new Server<ClientToServerEvents, ServerToClientEvents>();
  const engine = new Engine({ path: '/socket.io/' });
  io.bind(engine);

  const userRegistry = new UserRegistry();
  const rateLimiters = new RateLimiterRegistry();
  const db = new Database(':memory:');
  const accountStore = new AccountStore(db);
  const groupStore = new GroupStore();
  const userDirectory = new UserDirectory(db);
  const kickVoteStore = new KickVoteStore();
  const mediaAuth = new MediaAuth();
  const profileStore = new ProfileStore();
  const dmSettingsStore = new DmSettingsStore();
  const messageStore = new MessageStore(db);
  const offlineMessageStore = new OfflineMessageStore(db);
  const tombstoneStore = new TombstoneStore();

  createServer(
    io,
    userRegistry,
    rateLimiters,
    accountStore,
    groupStore,
    userDirectory,
    kickVoteStore,
    mediaAuth,
    profileStore,
    dmSettingsStore,
    tombstoneStore,
    messageStore,
    offlineMessageStore,
    null,
    null,
    null,
    new GroupInviteStore(),
    new AbuseReportStore(db),
    pino({ level: 'silent' }),
    livekit,
  );

  const handler = engine.handler();
  const bunServer = Bun.serve({
    port: 0,
    idleTimeout: 30,
    fetch: handler.fetch,
    websocket: handler.websocket,
  });
  const port = bunServer.port;
  if (port === undefined) throw new Error('no port assigned');

  return {
    port,
    messageStore,
    stop: () => {
      io.close();
      bunServer.stop();
      userRegistry.destroy();
      kickVoteStore.destroy();
      mediaAuth.destroy();
      profileStore.destroy();
      dmSettingsStore.destroy();
      rateLimiters.destroy();
      accountStore.destroy();
      groupStore.destroy();
    },
  };
}

const harness = startHarness();
const sfuHarness = startHarness({
  livekitUrl: 'wss://livekit.test',
  livekitApiKey: 'test-key',
  livekitApiSecret: 'test-secret',
});
const clients: TestClient[] = [];

afterAll(() => {
  harness.stop();
  sfuHarness.stop();
});

afterEach(() => {
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
  clients.length = 0;
});

async function joinedPair(
  port: number,
  prefix: string,
): Promise<{ a: TestClient; b: TestClient; usersA: UserInfo[]; group: GroupInfo }> {
  const a = createClient(port);
  const b = createClient(port);
  clients.push(a, b);
  await Promise.all([connect(a), connect(b)]);
  const joinedA = await join(a, `${prefix}a`);
  await join(b, `${prefix}b`);
  const group = await createGroup(a, `${prefix} group`, [`${prefix}b`]);
  const usersA = [...joinedA.users];
  return { a, b, usersA, group };
}

async function joinedTrio(
  port: number,
  prefix: string,
  options?: { withC?: boolean },
): Promise<{
  a: TestClient;
  b: TestClient;
  c: TestClient;
  userA: UserInfo;
  group: GroupInfo;
}> {
  const a = createClient(port);
  const b = createClient(port);
  const c = createClient(port);
  clients.push(a, b, c);
  await Promise.all([connect(a), connect(b), connect(c)]);
  const joinedA = await join(a, `${prefix}a`);
  await join(b, `${prefix}b`);
  await join(c, `${prefix}c`);
  // c joins the directory but is NOT a group member unless withC is set.
  const members = options?.withC === true ? [`${prefix}b`, `${prefix}c`] : [`${prefix}b`];
  const group = await createGroup(a, `${prefix} group`, members);
  const userA = joinedA.users.find((u) => u.username === `${prefix}a`);
  if (userA === undefined) throw new Error('creator user missing');
  return { a, b, c, userA, group };
}

const IV = 'YWJjZGVmZ2hpamtsbW5vcA';
const cipher = (text: string) => [{ to: 'x', ciphertext: text, iv: IV }];

describe('in-call chat (1:1)', () => {
  test('CC1: relays ciphertext verbatim to the target and echoes to the sender', async () => {
    const { a, b } = await joinedPair(harness.port, 'cc1_');

    const forB = waitEvent<CallChatRelay>(b, EVENTS.SERVER.CALL_CHAT);
    const forA = waitEvent<CallChatRelay>(a, EVENTS.SERVER.CALL_CHAT);
    a.emit(EVENTS.CLIENT.CALL_CHAT, { to: 'cc1_b', ciphertext: 'opaque-payload', iv: IV });

    const [relayB, relayA] = await Promise.all([forB, forA]);
    expect(relayB.fromUsername).toBe('cc1_a');
    expect(relayB.ciphertext).toBe('opaque-payload');
    expect(relayB.iv).toBe(IV);
    expect(typeof relayB.at).toBe('number');
    expect(relayA.ciphertext).toBe('opaque-payload');
  });

  test('CC2: an unknown target silently drops the message (no queue, no error)', async () => {
    const { a } = await joinedPair(harness.port, 'cc2_');

    let received = false;
    let errored = false;
    a.on(EVENTS.SERVER.CALL_CHAT, () => {
      received = true;
    });
    a.on(EVENTS.SERVER.ERROR, () => {
      errored = true;
    });
    a.emit(EVENTS.CLIENT.CALL_CHAT, { to: 'ghost_user', ciphertext: 'x', iv: IV });
    await delay(120);

    expect(received).toBe(false);
    expect(errored).toBe(false);
  });

  test('CC3: oversized ciphertext fails validation and is not delivered', async () => {
    const { a, b } = await joinedPair(harness.port, 'cc3_');

    let received = false;
    b.on(EVENTS.SERVER.CALL_CHAT, () => {
      received = true;
    });
    a.emit(EVENTS.CLIENT.CALL_CHAT, {
      to: 'cc3_b',
      ciphertext: 'x'.repeat(30_001),
      iv: IV,
    });
    await delay(120);

    expect(received).toBe(false);
  });
});

describe('in-call chat (group)', () => {
  test('CC4: fan-out reaches every other member with ciphertexts verbatim and echoes to the sender', async () => {
    const { a, b, group } = await joinedPair(harness.port, 'cc4_');

    const forB = waitEvent<GroupCallChatRelay>(b, EVENTS.SERVER.GROUP_CALL_CHAT);
    const forA = waitEvent<GroupCallChatRelay>(a, EVENTS.SERVER.GROUP_CALL_CHAT);
    a.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, {
      groupId: group.groupId,
      ciphertexts: [
        { to: 'cc4_b', ciphertext: 'for-b', iv: IV },
        { to: 'cc4_a', ciphertext: 'for-a', iv: IV },
      ],
    });

    const [relayB, relayA] = await Promise.all([forB, forA]);
    expect(relayB.groupId).toBe(group.groupId);
    expect(relayB.fromUsername).toBe('cc4_a');
    expect(relayB.ciphertexts).toEqual([
      { to: 'cc4_b', ciphertext: 'for-b', iv: IV },
      { to: 'cc4_a', ciphertext: 'for-a', iv: IV },
    ]);
    expect(typeof relayB.at).toBe('number');
    expect(relayA.ciphertexts).toHaveLength(2);
  });

  test('CC5: a non-member send is rejected with the frozen error', async () => {
    const { c, group } = await joinedTrio(harness.port, 'cc5_');

    const rejected = waitEvent<ErrorPayload>(c, EVENTS.SERVER.ERROR);
    c.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, {
      groupId: group.groupId,
      ciphertexts: cipher('sneak'),
    });

    expect((await rejected).message).toBe('You are not a member of this group');
  });

  test('CC6: strict validation rejects unknown fields', async () => {
    const { a, group } = await joinedTrio(harness.port, 'cc6_');

    const rejected = waitEvent<ErrorPayload>(a, EVENTS.SERVER.ERROR);
    a.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, {
      groupId: group.groupId,
      ciphertexts: cipher('x'),
      extra: true,
    });

    expect((await rejected).message.length).toBeGreaterThan(0);
  });

  test('CC7: the sender rate limit trips after the 10/s budget', async () => {
    const { a, group } = await joinedPair(harness.port, 'cc7_');

    let limited = false;
    a.on(EVENTS.SERVER.ERROR, (payload: ErrorPayload) => {
      if (payload.message === 'Rate limit exceeded') limited = true;
    });
    for (let i = 0; i < 50; i += 1) {
      a.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, {
        groupId: group.groupId,
        ciphertexts: cipher(`burst-${i}`),
      });
    }
    await delay(300);

    expect(limited).toBe(true);
  });

  test('CC8: chat and key relays never touch the message store', async () => {
    const { a, b, group } = await joinedPair(harness.port, 'cc8_');
    const storeSpy = spyOn(harness.messageStore, 'store');

    const chatForB = waitEvent<GroupCallChatRelay>(b, EVENTS.SERVER.GROUP_CALL_CHAT);
    a.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, {
      groupId: group.groupId,
      ciphertexts: cipher('ephemeral-chat'),
    });
    await chatForB;
    expect(storeSpy.mock.calls.length).toBe(0);

    const keyForB = waitEvent<GroupCallKeyRelay>(b, EVENTS.SERVER.GROUP_CALL_KEY);
    a.emit(EVENTS.CLIENT.GROUP_CALL_KEY, {
      groupId: group.groupId,
      ciphertexts: cipher('media-key'),
    });
    await keyForB;
    expect(storeSpy.mock.calls.length).toBe(0);

    // Positive control: a real message in a persistent room DOES store, so
    // the zero above proves the spy works rather than never firing.
    const persistent = await createGroup(a, 'cc8 persistent', ['cc8_b'], { persistent: true });
    const storedForA = waitEvent(a, EVENTS.SERVER.GROUP_MESSAGE);
    a.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: crypto.randomUUID(),
      groupId: persistent.groupId,
      ciphertexts: cipher('kept'),
    });
    await storedForA;
    expect(storeSpy.mock.calls.length).toBe(1);

    storeSpy.mockRestore();
  });
});

describe('raise-hand', () => {
  test('CC9: mesh raise fans out, roster snapshots it for joiners, repeats are silent', async () => {
    const { a, b, c, userA, group } = await joinedTrio(harness.port, 'cc9_', { withC: true });

    const rosterForA = waitEvent<GroupCallRosterPayload>(a, EVENTS.SERVER.GROUP_CALL_ROSTER);
    const rosterForB = waitEvent<GroupCallRosterPayload>(b, EVENTS.SERVER.GROUP_CALL_ROSTER);
    a.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    b.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    await Promise.all([rosterForA, rosterForB]);

    const raiseForB = waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);
    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });
    const raised = await raiseForB;
    expect(raised.fromUsername).toBe('cc9_a');
    expect(raised.raised).toBe(true);

    // A repeat raise changes nothing, so no second fan-out arrives.
    let repeats = 0;
    b.on(EVENTS.SERVER.GROUP_CALL_HAND, () => {
      repeats += 1;
    });
    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });
    await delay(120);
    expect(repeats).toBe(0);

    // A late mesh joiner learns the raised hand from the roster snapshot.
    const rosterForC = waitEvent<GroupCallRosterPayload>(c, EVENTS.SERVER.GROUP_CALL_ROSTER);
    c.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    const roster = await rosterForC;
    expect(roster.hands[String(userA.userId)]).toBe(true);

    const lowerForB = waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);
    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: false });
    expect((await lowerForB).raised).toBe(false);
  });

  test('CC10: leaving the call clears the raised hand for later joiners', async () => {
    const { a, b, group } = await joinedPair(harness.port, 'cc10_');

    const rosterForA = waitEvent<GroupCallRosterPayload>(a, EVENTS.SERVER.GROUP_CALL_ROSTER);
    a.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    await rosterForA;

    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });
    await waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);

    a.emit(EVENTS.CLIENT.GROUP_CALL_LEAVE, { groupId: group.groupId });
    await waitEvent(a, EVENTS.SERVER.GROUP_CALL_LEFT);

    const rosterAgain = waitEvent<GroupCallRosterPayload>(a, EVENTS.SERVER.GROUP_CALL_ROSTER);
    a.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    expect((await rosterAgain).hands).toEqual({});
  });

  test('CC11: a dropped socket lowers the hand for everyone', async () => {
    const { a, b, group } = await joinedPair(harness.port, 'cc11_');

    const rosterForA = waitEvent<GroupCallRosterPayload>(a, EVENTS.SERVER.GROUP_CALL_ROSTER);
    a.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId: group.groupId });
    await rosterForA;
    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });
    await waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);

    const loweredForB = waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);
    a.disconnect();
    const lowered = await loweredForB;
    expect(lowered.fromUsername).toBe('cc11_a');
    expect(lowered.raised).toBe(false);
  });

  test('CC12: SFU joiners get a hand_state snapshot after credentials', async () => {
    const { a, b, userA, group } = await joinedTrio(sfuHarness.port, 'cc12_');
    // Topology switch keeps the trio's membership intact for an SFU room.
    const switched = waitEvent<NoticePayload>(a, EVENTS.SERVER.NOTICE).catch(() => null);
    a.emit(EVENTS.CLIENT.GROUP_TOPOLOGY, { groupId: group.groupId, topology: 'sfu' });
    await switched;

    const raiseForB = waitEvent<GroupCallHandRelay>(b, EVENTS.SERVER.GROUP_CALL_HAND);
    a.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });
    await raiseForB;

    const credentials = waitEvent<SfuCredentialsPayload>(
      a,
      EVENTS.SERVER.GROUP_CALL_SFU_CREDENTIALS,
    );
    const handState = waitEvent<GroupCallHandStatePayload>(a, EVENTS.SERVER.GROUP_CALL_HAND_STATE);
    a.emit(EVENTS.CLIENT.GROUP_CALL_SFU_TOKEN, { groupId: group.groupId });

    expect((await credentials).token.length).toBeGreaterThan(0);
    const snapshot = await handState;
    expect(snapshot.hands[String(userA.userId)]).toBe(true);
  });

  test('CC13: 1:1 hand relays to the peer', async () => {
    const { a, b } = await joinedPair(harness.port, 'cc13_');

    const forB = waitEvent<CallHandRelay>(b, EVENTS.SERVER.CALL_HAND);
    const forA = waitEvent<CallHandRelay>(a, EVENTS.SERVER.CALL_HAND);
    a.emit(EVENTS.CLIENT.CALL_HAND, { to: 'cc13_b', raised: true });

    const [relayB, relayA] = await Promise.all([forB, forA]);
    expect(relayB.fromUsername).toBe('cc13_a');
    expect(relayB.raised).toBe(true);
    expect(relayA.raised).toBe(true);
  });

  test('CC14: a non-member cannot toggle a hand', async () => {
    const { c, group } = await joinedTrio(harness.port, 'cc14_');

    const rejected = waitEvent<ErrorPayload>(c, EVENTS.SERVER.ERROR);
    c.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId: group.groupId, raised: true });

    expect((await rejected).message).toBe('You are not a member of this group');
  });
});

describe('SFU key relay', () => {
  test('CC15: fans out to members without echoing the sender and stores nothing', async () => {
    const { a, b, group } = await joinedPair(harness.port, 'cc15_');
    const storeSpy = spyOn(harness.messageStore, 'store');

    const forB = waitEvent<GroupCallKeyRelay>(b, EVENTS.SERVER.GROUP_CALL_KEY);
    let echoed = false;
    a.on(EVENTS.SERVER.GROUP_CALL_KEY, () => {
      echoed = true;
    });
    a.emit(EVENTS.CLIENT.GROUP_CALL_KEY, {
      groupId: group.groupId,
      ciphertexts: cipher('room-media-key'),
    });

    const relay = await forB;
    expect(relay.ciphertexts[0]?.ciphertext).toBe('room-media-key');
    await delay(120);
    expect(echoed).toBe(false);
    expect(storeSpy.mock.calls.length).toBe(0);
    storeSpy.mockRestore();
  });

  test('CC16: a non-member cannot distribute a key', async () => {
    const { c, group } = await joinedTrio(harness.port, 'cc16_');

    const rejected = waitEvent<ErrorPayload>(c, EVENTS.SERVER.ERROR);
    c.emit(EVENTS.CLIENT.GROUP_CALL_KEY, {
      groupId: group.groupId,
      ciphertexts: cipher('bad-key'),
    });

    expect((await rejected).message).toBe('You are not a member of this group');
  });
});
