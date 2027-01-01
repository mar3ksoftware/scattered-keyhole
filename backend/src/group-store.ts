import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type { CallTopology, GroupId, GroupInfo, GroupMember, UserId, UserInfo } from './types';
import { CONSTANTS, GroupId as makeGroupId } from './types';

type GroupStoreOptions = {
  /** 0 disables the self-destruct sweeper (tests drive it manually). */
  readonly sweepIntervalMs?: number;
  readonly now?: () => number;
  /**
   * Item 15.2: with a database, self-destruct rules are persisted
   * (`group_selfdestruct`) so a restart still sweeps a room whose
   * deadline arrives after the in-memory group row is gone — the rule
   * outlives the row it was set on and purges the persisted room rows.
   */
  readonly db?: Database;
};

// A rule as persisted: the live group row mirrors these fields for the
// wire; the row here is the source the sweeper reads.
type SelfDestructRule = {
  readonly destroyAt: number | null;
  readonly idleDays: number | null;
  readonly lastActivityAt: number;
};

// Sweep result handed to the purge consumer: `groups` still exist in
// memory (fan out `group:deleted` to their members), `orphanIds` are
// rules whose group died with a restart — purge their persisted rows
// silently, there is no member list left to notify.
export type SelfDestructPurge = {
  readonly groups: readonly GroupInfo[];
  readonly orphanIds: readonly GroupId[];
};

export class GroupStore {
  #groups: Map<GroupId, GroupInfo>;
  #rules: Map<GroupId, SelfDestructRule>;
  #db: Database | undefined;
  #now: () => number;
  #sweepTimer: ReturnType<typeof setInterval> | undefined;
  #onDue: ((purge: SelfDestructPurge) => void) | undefined;

  constructor(opts?: GroupStoreOptions) {
    this.#groups = new Map();
    this.#rules = new Map();
    this.#db = opts?.db;
    this.#now = opts?.now ?? Date.now;
    if (this.#db !== undefined) {
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS group_selfdestruct (
          group_id         TEXT PRIMARY KEY,
          destroy_at       INTEGER,
          idle_days        INTEGER,
          last_activity_at INTEGER NOT NULL
        );
      `);
      const rows = this.#db
        .query('SELECT group_id, destroy_at, idle_days, last_activity_at FROM group_selfdestruct')
        .all() as {
        group_id: string;
        destroy_at: number | null;
        idle_days: number | null;
        last_activity_at: number;
      }[];
      for (const row of rows) {
        this.#rules.set(makeGroupId(row.group_id), {
          destroyAt: row.destroy_at,
          idleDays: row.idle_days,
          lastActivityAt: row.last_activity_at,
        });
      }
    }
    const sweepIntervalMs = opts?.sweepIntervalMs ?? CONSTANTS.SELF_DESTRUCT_SWEEP_INTERVAL_MS;
    if (sweepIntervalMs > 0) {
      this.#sweepTimer = setInterval(() => this.#runSelfDestructSweep(), sweepIntervalMs);
    }
  }

  createGroup(
    name: string,
    creator: UserInfo,
    description = '',
    persistent = false,
    topology: CallTopology = 'mesh',
  ): GroupInfo {
    const groupId = makeGroupId(randomUUID());
    const now = this.#now();
    const creatorMember: GroupMember = {
      userId: creator.userId,
      username: creator.username,
      isAdmin: true,
      role: 'owner',
    };
    const group: GroupInfo = {
      groupId,
      name,
      description,
      disappearing: 0,
      persistent,
      topology,
      announceOnly: false,
      members: [creatorMember],
      createdBy: creator.userId,
      createdAt: now,
      // Item 15.2: no rules yet; the idle clock starts at creation.
      destroyAt: null,
      idleDays: null,
      lastActivityAt: now,
    };
    this.#groups.set(groupId, group);
    return group;
  }

  // Partial edit: only the provided fields change, the rest is carried over.
  updateGroup(
    groupId: GroupId,
    patch: {
      readonly name?: string | undefined;
      readonly description?: string | undefined;
      readonly topology?: CallTopology | undefined;
      readonly persistent?: boolean | undefined;
      readonly announceOnly?: boolean | undefined;
    },
  ): GroupInfo | undefined {
    const group = this.#groups.get(groupId);
    if (group === undefined) return undefined;

    const updated: GroupInfo = {
      ...group,
      name: patch.name ?? group.name,
      description: patch.description ?? group.description,
      topology: patch.topology ?? group.topology,
      persistent: patch.persistent ?? group.persistent,
      announceOnly: patch.announceOnly ?? group.announceOnly,
    };
    this.#groups.set(groupId, updated);
    return updated;
  }

  setDisappearing(groupId: GroupId, seconds: number): GroupInfo | undefined {
    const group = this.#groups.get(groupId);
    if (group === undefined) return undefined;

    const updated: GroupInfo = { ...group, disappearing: seconds };
    this.#groups.set(groupId, updated);
    return updated;
  }

  // ── Item 15.2: self-destruct ───────────────────────────────────────────

  // Bumps the idle clock. Called for every accepted group message send;
  // group creation seeds it with the row itself. An active rule carries
  // its own copy of the clock so it stays accurate across restarts.
  touchGroup(groupId: GroupId): void {
    const group = this.#groups.get(groupId);
    if (group === undefined) return;
    const now = this.#now();
    this.#groups.set(groupId, { ...group, lastActivityAt: now });
    const rule = this.#rules.get(groupId);
    if (rule !== undefined) this.#saveRule(groupId, { ...rule, lastActivityAt: now });
  }

  // Applies the given rules; omitted fields keep their current value and
  // `null`/0 clears a rule (wire contract: "0/null clears"). The rule is
  // written through to SQLite whenever at least one rule stays active.
  setSelfDestruct(
    groupId: GroupId,
    patch: {
      readonly destroyAt?: number | null;
      readonly idleDays?: number | null;
    },
  ): GroupInfo | undefined {
    const group = this.#groups.get(groupId);
    if (group === undefined) return undefined;

    const clearAt = patch.destroyAt === undefined || patch.destroyAt === 0;
    const clearIdle = patch.idleDays === undefined || patch.idleDays === 0;
    const updated: GroupInfo = {
      ...group,
      destroyAt:
        patch.destroyAt === undefined
          ? (group.destroyAt ?? null)
          : clearAt
            ? null
            : patch.destroyAt,
      idleDays:
        patch.idleDays === undefined ? (group.idleDays ?? null) : clearIdle ? null : patch.idleDays,
    };
    this.#groups.set(groupId, updated);

    const destroyAt = updated.destroyAt ?? null;
    const idleDays = updated.idleDays ?? null;
    if (destroyAt !== null || (idleDays !== null && idleDays > 0)) {
      const previous = this.#rules.get(groupId);
      this.#saveRule(groupId, {
        destroyAt,
        idleDays,
        lastActivityAt: previous?.lastActivityAt ?? updated.lastActivityAt ?? this.#now(),
      });
    } else {
      this.#deleteRule(groupId);
    }
    return updated;
  }

  // A rule is due when its fixed deadline has passed or its idle window
  // has elapsed since the last activity.
  isSelfDestructDue(rule: SelfDestructRule, now = this.#now()): boolean {
    if (rule.destroyAt !== null && now >= rule.destroyAt) return true;

    const idleDays = rule.idleDays ?? null;
    if (idleDays !== null && idleDays > 0 && now - rule.lastActivityAt >= idleDays * 86_400_000) {
      return true;
    }
    return false;
  }

  // Removes and returns every due rule's consumers: live groups (the
  // purge consumer fans out `group:deleted` before the row is gone) and
  // orphan rules whose group died with a restart (persisted rows only).
  sweepSelfDestruct(now = this.#now()): SelfDestructPurge {
    const groups: GroupInfo[] = [];
    const orphanIds: GroupId[] = [];
    for (const [groupId, rule] of this.#rules) {
      if (!this.isSelfDestructDue(rule, now)) continue;
      this.#deleteRule(groupId);
      const group = this.#groups.get(groupId);
      if (group !== undefined) {
        this.#groups.delete(groupId);
        groups.push(group);
      } else {
        orphanIds.push(groupId);
      }
    }
    return { groups, orphanIds };
  }

  // Registers the purge consumer (server.ts) that wipes the room's
  // persisted rows and broadcasts `group:deleted`.
  setSelfDestructHandler(handler: (purge: SelfDestructPurge) => void): void {
    this.#onDue = handler;
  }

  #saveRule(groupId: GroupId, rule: SelfDestructRule): void {
    this.#rules.set(groupId, rule);
    if (this.#db === undefined) return;
    this.#db.run(
      'INSERT INTO group_selfdestruct (group_id, destroy_at, idle_days, last_activity_at) ' +
        'VALUES (?, ?, ?, ?) ON CONFLICT(group_id) DO UPDATE SET ' +
        'destroy_at = excluded.destroy_at, idle_days = excluded.idle_days, ' +
        'last_activity_at = excluded.last_activity_at',
      [String(groupId), rule.destroyAt, rule.idleDays, rule.lastActivityAt],
    );
  }

  #deleteRule(groupId: GroupId): void {
    this.#rules.delete(groupId);
    if (this.#db === undefined) return;
    this.#db.run('DELETE FROM group_selfdestruct WHERE group_id = ?', [String(groupId)]);
  }

  #runSelfDestructSweep(): void {
    // No consumer yet (boot ordering): keep the rules so the first tick
    // after registration still sees them.
    if (this.#onDue === undefined) return;
    const purge = this.sweepSelfDestruct();
    if (purge.groups.length === 0 && purge.orphanIds.length === 0) return;
    try {
      this.#onDue(purge);
    } catch {
      // The rules are already removed; a purge failure must never take
      // the sweep timer down (the handler logs its own errors).
    }
  }

  getGroup(groupId: GroupId): GroupInfo | undefined {
    return this.#groups.get(groupId);
  }

  getGroupsForUser(userId: UserId): readonly GroupInfo[] {
    return Array.from(this.#groups.values()).filter((g) =>
      g.members.some((m) => m.userId === userId),
    );
  }

  addGroupMember(groupId: GroupId, userId: UserId, username: string): boolean {
    const group = this.#groups.get(groupId);
    if (group === undefined) return false;
    if (group.members.some((m) => m.userId === userId)) return false;

    const newMember: GroupMember = { userId, username, isAdmin: false, role: 'member' };
    const updated: GroupInfo = { ...group, members: [...group.members, newMember] };
    this.#groups.set(groupId, updated);
    return true;
  }

  removeGroupMember(groupId: GroupId, userId: UserId): boolean {
    const group = this.#groups.get(groupId);
    if (group === undefined) return false;
    if (group.createdBy === userId) return false;
    if (!group.members.some((m) => m.userId === userId)) return false;

    const updated: GroupInfo = {
      ...group,
      members: group.members.filter((m) => m.userId !== userId),
    };
    this.#groups.set(groupId, updated);
    return true;
  }

  isMember(groupId: GroupId, userId: UserId): boolean {
    const group = this.#groups.get(groupId);
    if (group === undefined) return false;
    return group.members.some((m) => m.userId === userId);
  }

  setMemberAdmin(groupId: GroupId, username: string, isAdmin: boolean): GroupInfo | undefined {
    const group = this.#groups.get(groupId);
    if (group === undefined) return undefined;
    const target = group.members.find((m) => m.username === username);
    if (target === undefined) return undefined;
    // Owner's admin status is immutable.
    if (target.userId === group.createdBy) return undefined;

    const updated: GroupInfo = {
      ...group,
      members: group.members.map((m) =>
        m.username === username ? { ...m, isAdmin, role: isAdmin ? 'admin' : 'member' } : m,
      ),
    };
    this.#groups.set(groupId, updated);
    return updated;
  }

  // Item 12.2: fixed roles. 'admin' and 'moderator' flip isAdmin for wire
  // compat; the owner role is immutable and not settable here.
  setMemberRole(
    groupId: GroupId,
    username: string,
    role: 'admin' | 'moderator' | 'member',
  ): GroupInfo | undefined {
    const group = this.#groups.get(groupId);
    if (group === undefined) return undefined;
    const target = group.members.find((m) => m.username === username);
    if (target === undefined) return undefined;
    if (target.userId === group.createdBy) return undefined;

    const updated: GroupInfo = {
      ...group,
      members: group.members.map((m) =>
        m.username === username ? { ...m, isAdmin: role === 'admin', role } : m,
      ),
    };
    this.#groups.set(groupId, updated);
    return updated;
  }

  destroy(): void {
    if (this.#sweepTimer !== undefined) {
      clearInterval(this.#sweepTimer);
      this.#sweepTimer = undefined;
    }
    this.#onDue = undefined;
    this.#groups.clear();
    // Rules stay in SQLite on purpose: they are the restart-safety net.
    this.#rules.clear();
  }
}
