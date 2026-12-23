// ── Redial list (Item 13, decision 7) ─────────────────────────────────────
//
// Client RAM only: never persisted, wiped on logout, gone on app restart by
// construction. The server learns nothing from redial.

/// One redial entry: peer username plus the freshest connect timestamp.
class RecentCall {
  const RecentCall({required this.peer, required this.at});

  final String peer;
  final int at;
}

/// Full list cap from the spec; the call entry sheet only *shows* a few.
const int recentCallsCap = 10;

/// Reconnects move the peer to the front with the freshest timestamp and
/// never grow the list past the cap.
List<RecentCall> pushRecentCall(List<RecentCall> list, String peer, int at) {
  final without = list.where((entry) => entry.peer != peer).toList();
  return <RecentCall>[RecentCall(peer: peer, at: at), ...without]
      .take(recentCallsCap)
      .toList();
}

/// Peers shown in the call entry sheet, most recent first.
List<RecentCall> recentCallTargets(List<RecentCall> list, int visible) {
  if (visible <= 0) return const <RecentCall>[];
  return list.take(visible).toList();
}
