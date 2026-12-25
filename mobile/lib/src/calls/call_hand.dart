// ── Raise-hand state (Item 13, decision 3) ────────────────────────────────
//
// Pure reducers over the topology-agnostic hand map the server relays.
// Keys are userIds for group calls (roster shape) and usernames for 1:1
// (`call:hand` has no server state, so the peer key is its username).
// Absent = hand down; only raised entries are stored.

/// Current raised hands keyed by userId (group) or username (1:1 peer).
typedef HandState = Map<String, bool>;

/// Applies one `call:hand` / `group_call:hand` relay. Returns the same map
/// instance when the change is a no-op so listeners can skip a rebuild.
Map<String, bool> applyHandRelay(Map<String, bool> state, String key, bool raised) {
  final isRaised = state[key] == true;
  if (raised == isRaised) return state;
  if (!raised) {
    final next = Map<String, bool>.of(state);
    next.remove(key);
    return next;
  }
  return <String, bool>{...state, key: true};
}

/// Roster / hand_state snapshots arrive as `{userId: bool}` maps; a missing
/// or false entry means the hand is down.
Map<String, bool> handsFromSnapshot(Map<Object?, Object?>? snapshot) {
  if (snapshot == null) return <String, bool>{};
  final next = <String, bool>{};
  snapshot.forEach((key, raised) {
    if (key is String && raised == true) next[key] = true;
  });
  return next;
}

bool isHandRaised(Map<String, bool> state, String key) => state[key] == true;

List<String> raisedHandKeys(Map<String, bool> state) => state.keys.toList();

/// 1:1 pair state: our own flag plus the peer's, reset at call start.
class CallHandPair {
  const CallHandPair({required this.self, required this.peer});

  final bool self;
  final bool peer;

  @override
  bool operator ==(Object other) =>
      other is CallHandPair && other.self == self && other.peer == peer;

  @override
  int get hashCode => Object.hash(self, peer);
}

const CallHandPair callHandDown = CallHandPair(self: false, peer: false);

/// Which half of the 1:1 hand pair a relay applies to.
enum CallHandWho { self, peer }

CallHandPair applyCallHandPair(CallHandPair state, CallHandWho who, bool raised) {
  final current = who == CallHandWho.self ? state.self : state.peer;
  if (current == raised) return state;
  return who == CallHandWho.self
      ? CallHandPair(self: raised, peer: state.peer)
      : CallHandPair(self: state.self, peer: raised);
}
