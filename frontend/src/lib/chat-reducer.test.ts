import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, reducer } from '../context/ChatContext';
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
