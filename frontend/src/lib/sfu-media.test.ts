import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSfuMediaGate, sfuMediaKeyReady, sfuMediaWant } from './sfu-media';

test('gate starts keyless with mic and camera wanted, screen off', () => {
  const gate = createSfuMediaGate();
  assert.equal(gate.keyReady, false);
  assert.deepEqual(gate.wants, { mic: true, camera: true, screen: false });
});

test('first key replays the pending wants and opens the inbound side', () => {
  const result = sfuMediaKeyReady(createSfuMediaGate());
  assert.equal(result.gate.keyReady, true);
  assert.deepEqual(result.effects, [
    { kind: 'publish-mic', enabled: true },
    { kind: 'publish-camera', enabled: true },
    { kind: 'publish-screen', enabled: false },
    { kind: 'subscribe-all' },
  ]);
});

test('a second key is a no-op — the provider swap needs no media churn', () => {
  const first = sfuMediaKeyReady(createSfuMediaGate());
  const second = sfuMediaKeyReady(first.gate);
  assert.deepEqual(second.effects, []);
  assert.equal(second.gate.keyReady, true);
});

test('toggles before the key are deferred, then replayed on key arrival', () => {
  let result = sfuMediaWant(createSfuMediaGate(), 'mic', false);
  assert.deepEqual(result.effects, []);
  result = sfuMediaWant(result.gate, 'screen', true);
  assert.deepEqual(result.effects, []);
  assert.deepEqual(result.gate.wants, { mic: false, camera: true, screen: true });

  const ready = sfuMediaKeyReady(result.gate);
  assert.deepEqual(ready.effects, [
    { kind: 'publish-mic', enabled: false },
    { kind: 'publish-camera', enabled: true },
    { kind: 'publish-screen', enabled: true },
    { kind: 'subscribe-all' },
  ]);
});

test('toggles after the key apply immediately, one effect each', () => {
  const ready = sfuMediaKeyReady(createSfuMediaGate());
  const muted = sfuMediaWant(ready.gate, 'mic', false);
  assert.deepEqual(muted.effects, [{ kind: 'publish-mic', enabled: false }]);
  const unmuted = sfuMediaWant(muted.gate, 'mic', true);
  assert.deepEqual(unmuted.effects, [{ kind: 'publish-mic', enabled: true }]);
});

test('toggling to the current value changes nothing', () => {
  const ready = sfuMediaKeyReady(createSfuMediaGate());
  const again = sfuMediaWant(ready.gate, 'camera', true);
  assert.deepEqual(again.effects, []);
  assert.equal(again.gate, ready.gate);
});
