// ── Item 12.4: device-local block list ──
// Purely client-side: stored in localStorage, never synced, server sees
// nothing. A blocked user's inbound DMs and group messages are dropped at
// receive; outbound DMs to a blocked user are refused.

const STORAGE_KEY = 'sk.blocked';

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

export function readBlocked(): readonly string[] {
  const store = storage();
  if (store === null) return [];
  const raw = store.getItem(STORAGE_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
  } catch {
    return [];
  }
}

export function isBlocked(username: string, blocked: readonly string[]): boolean {
  return blocked.includes(username);
}

// Returns the updated list (write-through) — null when nothing changed.
export function addBlocked(username: string): readonly string[] | null {
  const current = readBlocked();
  if (current.includes(username)) return null;
  const next = [...current, username];
  storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function removeBlocked(username: string): readonly string[] | null {
  const current = readBlocked();
  if (!current.includes(username)) return null;
  const next = current.filter((entry) => entry !== username);
  storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}
