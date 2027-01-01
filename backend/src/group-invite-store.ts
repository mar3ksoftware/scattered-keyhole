import { randomUUID } from 'node:crypto';
import type { GroupId, UserId } from './types';

// Item 12.1: invite records live and die with the group store — groups are
// in-memory, so invites must not outlive them. The server holds only the
// sha256 of the client-generated join key; the plaintext key never reaches
// this process in any storable form ("server only routes").

export type GroupInvite = {
  readonly inviteId: string;
  readonly groupId: GroupId;
  readonly keyHash: string;
  readonly createdBy: UserId;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly maxUses: number;
  uses: number;
  revoked: boolean;
  readonly approval: boolean;
  // Set by prune() the first time the invite is seen dead; the record is
  // dropped once the grace window runs out (distinct reasons until then).
  deadSince?: number | undefined;
};

export type JoinRequest = {
  readonly requestId: string;
  readonly inviteId: string;
  readonly groupId: GroupId;
  readonly userId: UserId;
  readonly username: string;
  readonly requestedAt: number;
  status: 'pending' | 'approved' | 'rejected';
};

export type JoinLookup =
  | { readonly ok: true; readonly invite: GroupInvite }
  | { readonly ok: false; readonly reason: 'invalid_key' | 'expired' | 'revoked' | 'exhausted' };

// How long an expired/revoked invite stays addressable so holders get a
// distinct reason instead of invalid_key; then it is pruned.
const INVITE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class GroupInviteStore {
  readonly #invites = new Map<string, GroupInvite>();
  readonly #requests = new Map<string, JoinRequest>();

  create(input: {
    readonly groupId: GroupId;
    readonly keyHash: string;
    readonly createdBy: UserId;
    readonly expiresAt: number;
    readonly maxUses: number;
    readonly approval: boolean;
  }): GroupInvite {
    const invite: GroupInvite = {
      inviteId: randomUUID(),
      groupId: input.groupId,
      keyHash: input.keyHash,
      createdBy: input.createdBy,
      createdAt: Date.now(),
      expiresAt: input.expiresAt,
      maxUses: input.maxUses,
      uses: 0,
      revoked: false,
      approval: input.approval,
    };
    this.#invites.set(invite.inviteId, invite);
    return invite;
  }

  list(groupId: GroupId): readonly GroupInvite[] {
    return Array.from(this.#invites.values()).filter((i) => i.groupId === groupId);
  }

  get(inviteId: string): GroupInvite | undefined {
    return this.#invites.get(inviteId);
  }

  revoke(groupId: GroupId, inviteId: string): GroupInvite | undefined {
    const invite = this.#invites.get(inviteId);
    if (invite === undefined || invite.groupId !== groupId) return undefined;
    invite.revoked = true;
    return invite;
  }

  // Capability check: only a matching keyHash narrows the reason — wrong
  // keys get the uniform invalid_key with no further oracle.
  findJoinable(groupId: GroupId, keyHash: string, now = Date.now()): JoinLookup {
    for (const invite of this.#invites.values()) {
      if (invite.groupId !== groupId || invite.keyHash !== keyHash) continue;
      if (invite.revoked) return { ok: false, reason: 'revoked' };
      if (invite.expiresAt <= now) return { ok: false, reason: 'expired' };
      if (invite.uses >= invite.maxUses) return { ok: false, reason: 'exhausted' };
      return { ok: true, invite };
    }
    return { ok: false, reason: 'invalid_key' };
  }

  markUsed(invite: GroupInvite): void {
    invite.uses += 1;
  }

  addRequest(input: {
    readonly invite: GroupInvite;
    readonly userId: UserId;
    readonly username: string;
  }): JoinRequest | undefined {
    // One live request per user+group: a re-send refreshes nothing.
    const existing = Array.from(this.#requests.values()).find(
      (r) =>
        r.groupId === input.invite.groupId && r.userId === input.userId && r.status === 'pending',
    );
    if (existing !== undefined) return undefined;

    const request: JoinRequest = {
      requestId: randomUUID(),
      inviteId: input.invite.inviteId,
      groupId: input.invite.groupId,
      userId: input.userId,
      username: input.username,
      requestedAt: Date.now(),
      status: 'pending',
    };
    this.#requests.set(request.requestId, request);
    return request;
  }

  requests(groupId: GroupId): readonly JoinRequest[] {
    return Array.from(this.#requests.values()).filter(
      (r) => r.groupId === groupId && r.status === 'pending',
    );
  }

  decide(groupId: GroupId, username: string, approve: boolean): JoinRequest | undefined {
    const request = Array.from(this.#requests.values()).find(
      (r) => r.groupId === groupId && r.username === username && r.status === 'pending',
    );
    if (request === undefined) return undefined;
    request.status = approve ? 'approved' : 'rejected';
    return request;
  }

  // Boot/idle sweep: stale requests drop; dead invites stay only through
  // their grace window so legitimate holders see a distinct reason.
  prune(now = Date.now()): void {
    for (const [id, invite] of this.#invites) {
      const dead = invite.revoked || invite.expiresAt <= now || invite.uses >= invite.maxUses;
      if (!dead) continue;
      invite.deadSince ??= now;
      if (now - invite.deadSince > INVITE_GRACE_MS) this.#invites.delete(id);
    }
    for (const [id, request] of this.#requests) {
      if (request.status !== 'pending') {
        this.#requests.delete(id);
        continue;
      }
      if (request.requestedAt + REQUEST_MAX_AGE_MS < now) {
        this.#requests.delete(id);
      }
    }
  }

  // Item 15.2: invites and join requests die with the room.
  purgeGroup(groupId: GroupId): void {
    for (const [id, invite] of this.#invites) {
      if (invite.groupId === groupId) this.#invites.delete(id);
    }
    for (const [id, request] of this.#requests) {
      if (request.groupId === groupId) this.#requests.delete(id);
    }
  }

  destroy(): void {
    this.#invites.clear();
    this.#requests.clear();
  }
}
