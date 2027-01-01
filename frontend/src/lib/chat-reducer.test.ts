import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, reducer } from '../context/ChatContext';
import type { DecryptedGroupMessage, GroupInfo, KickTally } from '../types';
import { CALL_HAND_DOWN } from './call-hand';
import { RECENT_CALLS_CAP } from './recent-calls';

type State = typeof initialState;

function liveCall(): State {
  let state = reducer(initialState, {
    type: 'SET_CALL_STATE',
    payload: { state: 'calling', peer: 'bob' },
  });
  state = reducer(state, {
    type: 'SET_CALL_CHAT',
    payload: { id: 'c1', fromUsername: 'alice', text: 'on my way', at: 1, self: true },
  });
  state = reducer(state, {
    type: 'SET_CALL_CHAT',
    payload: { id: 'c2', fromUsername: 'bob', text: 'sure', at: 2, self: false },
  });
  state = reducer(state, {
    type: 'SET_CALL_HAND',
    payload: { who: 'peer', raised: true },
  });
  state = reducer(state, {
    type: 'PUSH_RECENT_CALL',
    payload: { peer: 'bob', at: 2 },
  });
  return state;
}

test('going idle wipes the in-call transcript and hand flags', () => {
  const ended = reducer(liveCall(), {
    type: 'SET_CALL_STATE',
    payload: { state: 'idle', peer: null },
  });
  assert.deepEqual(ended.callChat, []);
  assert.deepEqual(ended.callHand, CALL_HAND_DOWN);
  assert.equal(ended.callPeer, null);
  assert.equal(ended.callState, 'idle');
  // The redial list is call-scoped only in time, not in lifetime: it must
  // survive the call (it dies on logout).
  assert.equal(ended.recentCalls.length, 1);
});

test('state changes inside a live call keep the transcript', () => {
  const connected = reducer(liveCall(), {
    type: 'SET_CALL_STATE',
    payload: { state: 'connected', peer: 'bob' },
  });
  assert.equal(connected.callChat.length, 2);
  assert.equal(connected.callHand.peer, true);
});

test('group call chat appends and wipes independently of the 1:1 chat', () => {
  let state = liveCall();
  state = reducer(state, {
    type: 'SET_GROUP_CALL_CHAT',
    payload: { id: 'g1', fromUsername: 'carol', text: 'hello room', at: 3, self: false },
  });
  assert.equal(state.groupCallChat.length, 1);
  assert.equal(state.callChat.length, 2);

  state = reducer(state, { type: 'WIPE_GROUP_CALL_CHAT' });
  assert.deepEqual(state.groupCallChat, []);
  assert.equal(state.callChat.length, 2, 'the 1:1 transcript is untouched');
});

test('logout wipes every call-scoped slice including the redial list', () => {
  let state = liveCall();
  state = reducer(state, {
    type: 'SET_GROUP_CALL_CHAT',
    payload: { id: 'g1', fromUsername: 'carol', text: 'hello room', at: 3, self: false },
  });
  assert.ok(state.callChat.length > 0 && state.recentCalls.length > 0);

  const out = reducer(state, { type: 'LOGOUT' });
  assert.deepEqual(out.callChat, []);
  assert.deepEqual(out.groupCallChat, []);
  assert.deepEqual(out.recentCalls, []);
  assert.deepEqual(out.callHand, CALL_HAND_DOWN);
  assert.equal(out.callState, 'idle');
  assert.equal(out.callPeer, null);
});

test('the redial list is capped and deduplicated by the reducer', () => {
  let state = initialState;
  for (let i = 0; i < RECENT_CALLS_CAP + 3; i += 1) {
    state = reducer(state, {
      type: 'PUSH_RECENT_CALL',
      payload: { peer: `user${i}`, at: i },
    });
  }
  assert.equal(state.recentCalls.length, RECENT_CALLS_CAP);
  // Re-dialling an existing peer moves it to the front without growth.
  const before = state.recentCalls.length;
  state = reducer(state, {
    type: 'PUSH_RECENT_CALL',
    payload: { peer: state.recentCalls[state.recentCalls.length - 1]?.peer ?? 'missing', at: 99 },
  });
  assert.equal(state.recentCalls.length, before);
  assert.equal(state.recentCalls[0]?.at, 99);
});

// ── Item 15.2: self-destruct reducer paths ──

const SD_GROUP: GroupInfo = {
  groupId: 'grp-1',
  name: 'Doomed',
  description: '',
  disappearing: 0,
  persistent: false,
  topology: 'mesh',
  announceOnly: false,
  members: [{ userId: 'u1', username: 'alice', isAdmin: true }],
  createdBy: 'alice',
  createdAt: 1,
};
const OTHER_GROUP: GroupInfo = { ...SD_GROUP, groupId: 'grp-2', name: 'Fine' };

function groupMsg(id: string, groupId: string): DecryptedGroupMessage {
  return {
    id,
    groupId,
    from: 'bob',
    fromUsername: 'bob',
    plaintext: '',
    body: 'hi',
    reply: null,
    edited: false,
    deleted: false,
    timestamp: 1,
    isOwn: false,
    decryptionFailed: false,
    media: null,
    poll: null,
  };
}

const SD_TALLY: KickTally = {
  groupId: 'grp-1',
  username: 'bob',
  votes: ['alice'],
  required: 2,
  status: 'active',
  expiresAt: 99,
};

// Two groups with a message each; the doomed one also carries an unread
// count, a pin and an active kick tally — everything PURGE_GROUP must drop.
function twoGroups(): State {
  let state = reducer(initialState, { type: 'SET_GROUPS', payload: [SD_GROUP, OTHER_GROUP] });
  state = reducer(state, { type: 'ADD_GROUP_MESSAGE', payload: groupMsg('m1', 'grp-1') });
  state = reducer(state, { type: 'ADD_GROUP_MESSAGE', payload: groupMsg('m2', 'grp-2') });
  state = reducer(state, {
    type: 'INCREMENT_UNREAD',
    payload: { key: 'group:grp-1', mention: true },
  });
  state = reducer(state, { type: 'SET_PIN', payload: { key: 'group:grp-1', targetId: 'm1' } });
  state = reducer(state, { type: 'SET_KICK_TALLIES', payload: [SD_TALLY] });
  return state;
}

test('APPLY_SELFDESTRUCT replaces both rules on the known group only', () => {
  const next = reducer(twoGroups(), {
    type: 'APPLY_SELFDESTRUCT',
    payload: { groupId: 'grp-1', destroyAt: 1_700_000_000_000, idleDays: 7 },
  });
  const doomed = next.groups.find((g) => g.groupId === 'grp-1');
  const fine = next.groups.find((g) => g.groupId === 'grp-2');
  assert.equal(doomed?.destroyAt, 1_700_000_000_000);
  assert.equal(doomed?.idleDays, 7);
  assert.equal(fine?.destroyAt, undefined, 'the other group keeps its (absent) rules');
  assert.equal(next.groups.length, 2);
});

test('APPLY_SELFDESTRUCT for an unknown group keeps the same state reference', () => {
  const state = twoGroups();
  const next = reducer(state, {
    type: 'APPLY_SELFDESTRUCT',
    payload: { groupId: 'ghost', destroyAt: 1, idleDays: null },
  });
  assert.equal(next, state);
});

test('PURGE_GROUP drops the room everywhere and leaves the others alone', () => {
  const next = reducer(twoGroups(), { type: 'PURGE_GROUP', payload: 'grp-1' });

  assert.deepEqual(
    next.groups.map((g) => g.groupId),
    ['grp-2'],
  );
  assert.deepEqual(
    next.groupMessages.map((m) => m.id),
    ['m2'],
    'the purged timeline goes, the other room keeps its messages',
  );
  assert.equal(next.unread['group:grp-1'], undefined);
  assert.equal(next.unread['group:grp-2'], undefined, 'no stray entry was created');
  assert.equal(next.pins['group:grp-1'], undefined);
  assert.equal(next.kickTallies.length, 0);
});

test('PURGE_GROUP for a room the client never saw is a no-op', () => {
  const state = twoGroups();
  const next = reducer(state, { type: 'PURGE_GROUP', payload: 'ghost' });
  assert.equal(next, state);
});
