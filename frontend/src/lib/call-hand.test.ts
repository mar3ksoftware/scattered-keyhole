import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyCallHandPair,
  applyHandRelay,
  CALL_HAND_DOWN,
  handsFromSnapshot,
  isHandRaised,
  raisedHandKeys,
} from './call-hand';

test('hand relays add, remove and ignore no-ops', () => {
  let state = applyHandRelay({}, 'u2', true);
  assert.equal(isHandRaised(state, 'u2'), true);
  // Idempotent repeat keeps the same object (no needless re-render).
  const again = applyHandRelay(state, 'u2', true);
  assert.equal(again, state);
  state = applyHandRelay(state, 'u2', false);
  assert.equal(isHandRaised(state, 'u2'), false);
  assert.deepEqual(raisedHandKeys(state), []);
});

test('snapshots drop false/absent entries', () => {
  const state = handsFromSnapshot({ u2: true, u3: false });
  assert.deepEqual(raisedHandKeys(state), ['u2']);
  assert.deepEqual(handsFromSnapshot(undefined), {});
});

test('the 1:1 hand pair tracks self and peer independently', () => {
  let pair = applyCallHandPair(CALL_HAND_DOWN, 'self', true);
  assert.equal(pair.self, true);
  assert.equal(pair.peer, false);
  pair = applyCallHandPair(pair, 'peer', true);
  assert.deepEqual(pair, { self: true, peer: true });
  // No-op applies return the same object.
  assert.equal(applyCallHandPair(pair, 'peer', true), pair);
  pair = applyCallHandPair(pair, 'self', false);
  assert.deepEqual(pair, { self: false, peer: true });
});
