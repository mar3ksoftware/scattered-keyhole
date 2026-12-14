// ── Tier-3 permission gate ──
// Shared decision (spec): groups = owner/admin only, DMs = either
// participant — the same admin concept as member add/remove. Item 4 later
// replaces these ad-hoc checks with the general toggle system.

import type { ConversationTarget, GroupInfo, GroupRole } from '../types';

export function isAdminOf(
  groups: readonly GroupInfo[],
  username: string | null,
  target: ConversationTarget,
): boolean {
  if (target.kind === 'dm') return true;
  if (username === null) return false;
  const group = groups.find((g) => g.groupId === target.groupId);
  if (group === undefined) return false;
  return group.members.find((m) => m.username === username)?.isAdmin === true;
}

// Whether a given user is an admin of the group identified by groupId.
// Used to render an admin badge next to a member's name in chat.
export function isGroupAdmin(
  groups: readonly GroupInfo[],
  groupId: string | undefined,
  username: string,
): boolean {
  if (groupId === undefined) return false;
  const group = groups.find((g) => g.groupId === groupId);
  if (group === undefined) return false;
  const member = group.members.find((m) => m.username === username);
  return member?.isAdmin === true || member?.userId === group.createdBy;
}

// ── Item 12.2: fixed roles ──
// Derive the effective role from the wire shape (older servers omit
// `role`: creator -> owner, isAdmin -> admin, else member). Ranking powers
// the `>= moderator` checks the server enforces — the UI must never offer
// an action the relay would reject.
const ROLE_RANK: Record<GroupRole, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };

export function roleOf(
  groups: readonly GroupInfo[],
  username: string | null,
  target: ConversationTarget,
): GroupRole | null {
  if (target.kind === 'dm' || username === null) return null;
  const group = groups.find((g) => g.groupId === target.groupId);
  if (group === undefined) return null;
  const member = group.members.find((m) => m.username === username);
  if (member === undefined) return null;
  if (member.role !== undefined) return member.role;
  if (member.userId === group.createdBy) return 'owner';
  return member.isAdmin ? 'admin' : 'member';
}

export function roleAtLeast(role: GroupRole | null, minimum: GroupRole): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

// Moderator+: may invite, add members directly, decide join requests and
// delete anyone's group message (server matrix, item 12.2).
export function isModeratorOf(
  groups: readonly GroupInfo[],
  username: string | null,
  target: ConversationTarget,
): boolean {
  return roleAtLeast(roleOf(groups, username, target), 'moderator');
}
