// ── Group metadata validation + full-state apply (spec A) ──
// Mirrors the server's Zod rules so invalid edits never reach the wire;
// extracted from the edit form for node-test coverage.

import type { CallTopology, GroupInfo, GroupInfoJson } from '../types';
import { CONSTANTS } from '../types';

// Name 1..50 after trimming — same limits the server enforces.
export function isValidGroupName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= CONSTANTS.MAX_GROUP_NAME_LENGTH;
}

// Description 0..256: empty is fine, over-length is not.
export function isValidGroupDescription(description: string): boolean {
  return description.length <= CONSTANTS.MAX_GROUP_DESCRIPTION_LENGTH;
}

// Save stays disabled until both fields pass (spec A edit form).
export function canSaveGroupEdit(name: string, description: string): boolean {
  return isValidGroupName(name) && isValidGroupDescription(description);
}

// The create form only needs a valid name; the optional description may be
// any length up to the cap and does not gate the submit button.
export function canCreateGroup(name: string, description: string): boolean {
  return isValidGroupName(name) && isValidGroupDescription(description);
}

export type GroupCreatePayload = {
  readonly name: string;
  readonly members: readonly string[];
  readonly description?: string;
  readonly persistent?: boolean;
  readonly topology?: CallTopology;
};

// Wire payload for `group:create`: optional fields are omitted rather than
// sent empty, so old servers see exactly the shape they always did. The
// topology picker always supplies a value, but the helper stays tolerant.
export function buildGroupCreatePayload(
  name: string,
  members: readonly string[],
  description?: string,
  persistent?: boolean,
  topology?: CallTopology,
): GroupCreatePayload {
  return {
    name,
    members,
    ...(description !== undefined && description.length > 0 ? { description } : {}),
    ...(persistent === true ? { persistent: true } : {}),
    ...(topology !== undefined ? { topology } : {}),
  };
}

// Old servers predate Tier-3 and group calls: omit those fields, so
// normalize on ingress and let downstream code treat them as present.
export function normalizeGroupInfo(group: GroupInfoJson): GroupInfo {
  return {
    ...group,
    description: group.description ?? '',
    disappearing: group.disappearing ?? 0,
    persistent: group.persistent ?? false,
    topology: group.topology ?? 'mesh',
    announceOnly: group.announceOnly ?? false,
  };
}

// Full-state apply from `group:updated`: the metadata travels together, so a
// known group gets the known fields replaced (other fields untouched) and an
// unknown groupId leaves the list alone. `topology` is optional so a reply
// from an older server does not drop a value we already hold.
export function applyGroupUpdated(
  groups: readonly GroupInfo[],
  update: {
    readonly groupId: string;
    readonly name: string;
    readonly description: string;
    readonly topology?: CallTopology;
    readonly persistent?: boolean;
  },
): readonly GroupInfo[] {
  const index = groups.findIndex((g) => g.groupId === update.groupId);
  if (index === -1) return groups;
  const current = groups[index];
  if (current === undefined) return groups;
  const next = groups.slice();
  next[index] = {
    ...current,
    name: update.name,
    description: update.description,
    ...(update.topology !== undefined ? { topology: update.topology } : {}),
    ...(update.persistent !== undefined ? { persistent: update.persistent } : {}),
  };
  return next;
}

// ── Item 15.2: self-destruct ──

// Full-state apply from `group:selfdestruct:changed`: both rule fields
// travel together, so a known group gets them replaced and an unknown
// groupId leaves the list alone (same contract as applyGroupUpdated).
export function applyGroupSelfDestruct(
  groups: readonly GroupInfo[],
  update: {
    readonly groupId: string;
    readonly destroyAt: number | null;
    readonly idleDays: number | null;
  },
): readonly GroupInfo[] {
  const index = groups.findIndex((g) => g.groupId === update.groupId);
  if (index === -1) return groups;
  const current = groups[index];
  if (current === undefined) return groups;
  const next = groups.slice();
  next[index] = { ...current, destroyAt: update.destroyAt, idleDays: update.idleDays };
  return next;
}

export type SelfDestructRules = {
  readonly destroyAt?: number | null | undefined;
  readonly idleDays?: number | null | undefined;
};

// Compact countdown for the header chip: the largest two non-zero units
// (days+hours, hours+minutes, minutes, seconds).
export function selfDestructCountdown(destroyAt: number, nowMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil((destroyAt - nowMs) / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

// Header chip label + accessible title; null when no rule is active. A
// fixed deadline outranks the idle window (it is the harder promise).
export function selfDestructChip(
  rules: SelfDestructRules,
  nowMs: number,
): { readonly text: string; readonly title: string } | null {
  const destroyAt = rules.destroyAt ?? null;
  if (destroyAt !== null) {
    const countdown = selfDestructCountdown(destroyAt, nowMs);
    return { text: `🔥 ${countdown}`, title: `Room will self-destruct in ${countdown}` };
  }
  const idleDays = rules.idleDays ?? null;
  if (idleDays !== null && idleDays > 0) {
    return {
      text: `🔥 idle ${idleDays}d`,
      title: `Room will self-destruct after ${idleDays} idle days`,
    };
  }
  return null;
}

// `datetime-local` value for a deadline in local time (minute precision).
export function toLocalInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Parse the modal's two inputs into a wire patch (empty = clear → null).
// Returns null when an input is invalid, so Apply can stay disabled
// instead of silently clearing a mistyped rule: the deadline must be a
// real future time within the server's horizon, the idle window an
// integer of 0 (clear) .. MAX_SELF_DESTRUCT_IDLE_DAYS.
export function parseSelfDestructForm(
  destroyAtLocal: string,
  idleInput: string,
  nowMs: number,
): { readonly destroyAt: number | null; readonly idleDays: number | null } | null {
  let destroyAt: number | null = null;
  if (destroyAtLocal !== '') {
    const ms = new Date(destroyAtLocal).getTime();
    if (!Number.isFinite(ms) || ms <= nowMs || ms > nowMs + CONSTANTS.SELF_DESTRUCT_HORIZON_MS) {
      return null;
    }
    destroyAt = ms;
  }

  let idleDays: number | null = null;
  if (idleInput !== '') {
    const n = Number(idleInput);
    if (!Number.isInteger(n) || n < 0 || n > CONSTANTS.MAX_SELF_DESTRUCT_IDLE_DAYS) {
      return null;
    }
    idleDays = n === 0 ? null : n;
  }

  return { destroyAt, idleDays };
}
