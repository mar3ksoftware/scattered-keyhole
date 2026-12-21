import type { GroupId, UserId } from './types';

// Item 13: ephemeral raise-hand state for group calls. Topology-agnostic —
// mesh and SFU participants share one map because neither roster alone
// covers both (SFU joiners never touch GroupCallRoster). Memory-only like
// the roster: a restart or a dropped socket empties it, and clients treat a
// missing entry as "hand down".
export class GroupCallHandState {
  #hands: Map<GroupId, Map<UserId, boolean>>;

  constructor() {
    this.#hands = new Map();
  }

  // Returns true when the stored state changed, so the server can skip
  // redundant fan-out for repeat raises/lowers.
  set(groupId: GroupId, userId: UserId, raised: boolean): boolean {
    let room = this.#hands.get(groupId);
    if (room === undefined) {
      if (!raised) return false;
      room = new Map();
      this.#hands.set(groupId, room);
    }
    const previous = room.get(userId) ?? false;
    if (previous === raised) return false;
    if (raised) {
      room.set(userId, true);
    } else {
      room.delete(userId);
      if (room.size === 0) this.#hands.delete(groupId);
    }
    return true;
  }

  // Only raised entries appear on the wire; absent = hand down.
  hands(groupId: GroupId): Readonly<Record<string, boolean>> {
    const room = this.#hands.get(groupId);
    if (room === undefined) return {};
    const out: Record<string, boolean> = {};
    for (const userId of room.keys()) out[String(userId)] = true;
    return out;
  }

  raised(groupId: GroupId, userId: UserId): boolean {
    return this.#hands.get(groupId)?.get(userId) === true;
  }

  // Mesh leave / per-room cleanup.
  remove(groupId: GroupId, userId: UserId): void {
    const room = this.#hands.get(groupId);
    if (room === undefined) return;
    room.delete(userId);
    if (room.size === 0) this.#hands.delete(groupId);
  }

  // Socket disconnect: clears the user everywhere and reports which rooms
  // lost a raised hand, so the caller can announce the lowering to members
  // (SFU rooms have no roster event to piggyback on).
  removeEverywhere(userId: UserId): readonly GroupId[] {
    const affected: GroupId[] = [];
    for (const [groupId, room] of this.#hands) {
      if (!room.delete(userId)) continue;
      affected.push(groupId);
      if (room.size === 0) this.#hands.delete(groupId);
    }
    return affected;
  }

  destroy(): void {
    this.#hands.clear();
  }
}
