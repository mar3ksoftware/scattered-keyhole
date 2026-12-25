// ── Redial list (Item 13, decision 7) ─────────────────────────────────
// Client RAM only: never persisted, wiped on logout by the reducer, gone
// on refresh by construction. The server learns nothing from redial.

export type RecentCall = {
  readonly peer: string;
  readonly at: number;
};

// Full list cap from the spec; the call row only *shows* a few.
export const RECENT_CALLS_CAP = 10;

// Reconnects move the peer to the front with the freshest timestamp and
// never grow the list past the cap.
export function pushRecentCall(
  list: readonly RecentCall[],
  peer: string,
  at: number,
): readonly RecentCall[] {
  const without = list.filter((entry) => entry.peer !== peer);
  return [{ peer, at }, ...without].slice(0, RECENT_CALLS_CAP);
}

// Peers shown in the idle call row, most recent first.
export function recentCallTargets(
  list: readonly RecentCall[],
  visible: number,
): readonly RecentCall[] {
  return list.slice(0, Math.max(0, visible));
}
