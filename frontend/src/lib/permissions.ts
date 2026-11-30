// ── Tier-3 permission gate ──
// Shared decision (spec): groups = owner/admin only, DMs = either
// participant — the same admin concept as member add/remove. Item 4 later
// replaces these ad-hoc checks with the general toggle system.

import type { ConversationTarget, GroupInfo } from '../types';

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
