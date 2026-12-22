// ── Raise-hand state (Item 13, decision 3) ────────────────────────────
// Pure reducers over the topology-agnostic hand map the server relays.
// Keys are userIds for group calls (roster shape) and usernames for 1:1
// (`call:hand` has no server state, so the peer key is its username).
// Absent = hand down; only raised entries are stored.

export type HandState = Readonly<Record<string, boolean>>;

export const EMPTY_HANDS: HandState = {};

export function applyHandRelay(state: HandState, key: string, raised: boolean): HandState {
  const isRaised = state[key] === true;
  if (raised === isRaised) return state;
  if (!raised) {
    const next = { ...state };
    delete next[key];
    return next;
  }
  return { ...state, [key]: true };
}

// Roster / hand_state snapshots arrive as `{userId: true}` maps; a missing
// or false entry means the hand is down.
export function handsFromSnapshot(
  snapshot: Readonly<Record<string, boolean>> | undefined,
): HandState {
  if (snapshot === undefined) return EMPTY_HANDS;
  const next: Record<string, boolean> = {};
  for (const [userId, raised] of Object.entries(snapshot)) {
    if (raised) next[userId] = true;
  }
  return next;
}

export function isHandRaised(state: HandState, key: string): boolean {
  return state[key] === true;
}

export function raisedHandKeys(state: HandState): readonly string[] {
  return Object.keys(state);
}

// 1:1 pair state: our own flag plus the peer's, reset at call start.
export type CallHandPair = {
  readonly self: boolean;
  readonly peer: boolean;
};

export const CALL_HAND_DOWN: CallHandPair = { self: false, peer: false };

export function applyCallHandPair(
  state: CallHandPair,
  who: 'self' | 'peer',
  raised: boolean,
): CallHandPair {
  if (state[who] === raised) return state;
  return who === 'self' ? { ...state, self: raised } : { ...state, peer: raised };
}
