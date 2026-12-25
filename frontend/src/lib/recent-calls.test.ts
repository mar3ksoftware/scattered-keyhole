import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pushRecentCall, RECENT_CALLS_CAP, recentCallTargets } from './recent-calls';

test('redial pushes move the peer to the front', () => {
  let list = pushRecentCall([], 'alice', 1);
  list = pushRecentCall(list, 'bob', 2);
  list = pushRecentCall(list, 'alice', 3);
  assert.deepEqual(
    list.map((entry) => entry.peer),
    ['alice', 'bob'],
  );
  assert.equal(list[0]?.at, 3, 'the reconnected peer carries the freshest timestamp');
});

test('the redial list never grows past the cap', () => {
  let list: readonly { peer: string; at: number }[] = [];
  for (let i = 0; i < RECENT_CALLS_CAP + 5; i += 1) {
    list = pushRecentCall(list, `user${i}`, i);
  }
  assert.equal(list.length, RECENT_CALLS_CAP);
  assert.equal(list[0]?.peer, `user${RECENT_CALLS_CAP + 4}`);
  assert.ok(!list.some((entry) => entry.peer === 'user0'), 'the oldest peer fell off the front');
});

test('the idle row shows at most the requested number of peers', () => {
  let list: readonly { peer: string; at: number }[] = [];
  for (let i = 0; i < 6; i += 1) list = pushRecentCall(list, `user${i}`, i);
  assert.equal(recentCallTargets(list, 3).length, 3);
  assert.equal(recentCallTargets(list, 0).length, 0);
  // Most recent first.
  assert.equal(recentCallTargets(list, 1)[0]?.peer, 'user5');
});
