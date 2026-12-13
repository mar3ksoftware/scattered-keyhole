import { randomUUID } from 'node:crypto';
import type { CallTopology, GroupId, GroupInfo, GroupMember, UserId, UserInfo } from './types';
import { GroupId as makeGroupId } from './types';

export class GroupStore {
  #groups: Map<GroupId, GroupInfo>;

  constructor() {
    this.#groups = new Map();
  }

  createGroup(
    name: string,
    creator: UserInfo,
    description = '',
    persistent = false,
    topology: CallTopology = 'mesh',
  ): GroupInfo {
    const groupId = makeGroupId(randomUUID());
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
      createdAt: Date.now(),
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
    this.#groups.clear();
  }
}
