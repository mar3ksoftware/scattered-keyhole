import type { SocketId, UserInfo } from './types';
import { CONSTANTS, UserId } from './types';

export class UserRegistry {
  #users: Map<UserId, UserInfo>;
  #pendingRemoval: Map<UserId, ReturnType<typeof setTimeout>>;
  #socketToUser: Map<SocketId, UserInfo>;
  // Item 14: extra device sockets (device:login) for a user who already has
  // an anchor socket. Side sockets resolve to the anchor's UserInfo so every
  // existing sender lookup keeps working; presence counts the user once.
  #sideSockets: Map<UserId, Set<SocketId>>;
  onUserRemoved: ((userId: UserId, username: string) => void) | undefined;

  constructor() {
    this.#users = new Map();
    this.#pendingRemoval = new Map();
    this.#socketToUser = new Map();
    this.#sideSockets = new Map();
    this.onUserRemoved = undefined;
  }

  #insertUser(userInfo: UserInfo, socketId: SocketId): UserInfo | undefined {
    for (const existing of this.#users.values()) {
      if (existing.username !== userInfo.username) {
        continue;
      }
      if (existing.userId !== userInfo.userId) {
        return undefined;
      }

      this.cancelPendingRemoval(existing.userId);
      this.#socketToUser.delete(existing.socketId);

      const updated: UserInfo = { ...userInfo, joinedAt: existing.joinedAt };
      this.#users.set(updated.userId, updated);
      this.#socketToUser.set(socketId, updated);
      // Side sockets hold the previous anchor object; refresh so lookups
      // always see the current one (same identity fields, new socketId).
      for (const [sideSocketId, entry] of this.#socketToUser) {
        if (entry.userId === updated.userId) {
          this.#socketToUser.set(sideSocketId, updated);
        }
      }
      return updated;
    }

    this.#users.set(userInfo.userId, userInfo);
    this.#socketToUser.set(socketId, userInfo);
    return userInfo;
  }

  addUser(username: string, socketId: SocketId): UserInfo | undefined {
    const userId = UserId(username);
    const userInfo: UserInfo = {
      userId,
      username,
      socketId,
      joinedAt: Date.now(),
    };
    return this.#insertUser(userInfo, socketId);
  }

  registerSocket(userId: UserId, username: string, socketId: SocketId): UserInfo | undefined {
    const userInfo: UserInfo = {
      userId,
      username,
      socketId,
      joinedAt: Date.now(),
    };
    return this.#insertUser(userInfo, socketId);
  }

  removeUser(userId: UserId): boolean {
    const user = this.#users.get(userId);
    if (!user) {
      return false;
    }
    this.#users.delete(userId);
    this.#socketToUser.delete(user.socketId);
    const sides = this.#sideSockets.get(userId);
    if (sides !== undefined) {
      for (const sideSocketId of sides) {
        this.#socketToUser.delete(sideSocketId);
      }
      this.#sideSockets.delete(userId);
    }
    const timer = this.#pendingRemoval.get(userId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#pendingRemoval.delete(userId);
    }
    return true;
  }

  removeUserBySocketId(socketId: SocketId): UserInfo | undefined {
    const user = this.#socketToUser.get(socketId);
    if (!user) {
      return undefined;
    }
    this.#users.delete(user.userId);
    this.#socketToUser.delete(socketId);
    // Drop every other mapping of this account too (anchor + sides): the
    // user entry is gone, so stale lookups must not resolve to a removed
    // user even when removal was triggered by a side socket.
    this.#socketToUser.delete(user.socketId);
    const sides = this.#sideSockets.get(user.userId);
    if (sides !== undefined) {
      for (const sideSocketId of sides) {
        this.#socketToUser.delete(sideSocketId);
      }
      this.#sideSockets.delete(user.userId);
    }
    const timer = this.#pendingRemoval.get(user.userId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#pendingRemoval.delete(user.userId);
    }
    return user;
  }

  getUser(userId: UserId): UserInfo | undefined {
    return this.#users.get(userId);
  }

  getUserByUsername(username: string): UserInfo | undefined {
    for (const user of this.#users.values()) {
      if (user.username === username) {
        return user;
      }
    }
    return undefined;
  }

  getUserBySocketId(socketId: SocketId): UserInfo | undefined {
    return this.#socketToUser.get(socketId);
  }

  // ── Item 14: multi-session (anchor + side sockets) ────────────────────

  // Attaches an additional device socket to an existing anchor user.
  // Cancels any pending grace removal: a live side socket keeps the account
  // online even if the anchor's transport dropped.
  addSideSocket(userId: UserId, socketId: SocketId): boolean {
    const anchor = this.#users.get(userId);
    if (anchor === undefined) return false;
    this.cancelPendingRemoval(userId);
    const sides = this.#sideSockets.get(userId) ?? new Set<SocketId>();
    sides.add(socketId);
    this.#sideSockets.set(userId, sides);
    this.#socketToUser.set(socketId, anchor);
    return true;
  }

  // Anchor socket id first, then sides — callers check liveness themselves.
  getSocketIdsForUser(userId: UserId): readonly SocketId[] {
    const anchor = this.#users.get(userId);
    if (anchor === undefined) return [];
    const ids: SocketId[] = [anchor.socketId];
    const sides = this.#sideSockets.get(userId);
    if (sides !== undefined) ids.push(...sides);
    return ids;
  }

  sideSocketCount(userId: UserId): number {
    return this.#sideSockets.get(userId)?.size ?? 0;
  }

  // A socket is the anchor iff the user entry it resolves to names it.
  isAnchorSocket(socketId: SocketId): boolean {
    const user = this.#socketToUser.get(socketId);
    return user !== undefined && user.socketId === socketId;
  }

  // Drops one socket's mappings. An anchor with remaining side sockets
  // promotes one of them (user stays online, no presence churn); a lone
  // anchor or a plain side socket is simply unmapped — the server decides
  // about grace timers and USER_LEFT around this call.
  detachSocket(socketId: SocketId): void {
    const user = this.#socketToUser.get(socketId);
    if (user === undefined) return;
    const sides = this.#sideSockets.get(user.userId);
    if (user.socketId !== socketId) {
      sides?.delete(socketId);
      if (sides !== undefined && sides.size === 0) this.#sideSockets.delete(user.userId);
      this.#socketToUser.delete(socketId);
      return;
    }

    this.#socketToUser.delete(socketId);
    if (sides !== undefined && sides.size > 0) {
      const promoted = sides.values().next().value as SocketId;
      sides.delete(promoted);
      if (sides.size === 0) this.#sideSockets.delete(user.userId);
      const anchor: UserInfo = { ...user, socketId: promoted };
      this.#users.set(user.userId, anchor);
      this.#socketToUser.set(promoted, anchor);
    }
  }

  getAllUsers(): readonly UserInfo[] {
    return Array.from(this.#users.values());
  }

  get size(): number {
    return this.#users.size;
  }

  markDisconnected(userId: UserId): void {
    const user = this.#users.get(userId);
    if (!user) {
      return;
    }
    const { username, socketId } = user;
    const timer = setTimeout(() => {
      this.#users.delete(userId);
      this.#pendingRemoval.delete(userId);
      this.#socketToUser.delete(socketId);
      this.onUserRemoved?.(userId, username);
    }, CONSTANTS.USER_STALE_TIMEOUT_MS);
    this.#pendingRemoval.set(userId, timer);
  }

  cancelPendingRemoval(userId: UserId): boolean {
    const timer = this.#pendingRemoval.get(userId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#pendingRemoval.delete(userId);
      return true;
    }
    return false;
  }

  destroy(): void {
    for (const timer of this.#pendingRemoval.values()) {
      clearTimeout(timer);
    }
    this.#pendingRemoval.clear();
    this.#users.clear();
    this.#socketToUser.clear();
    this.#sideSockets.clear();
    this.onUserRemoved = undefined;
  }
}
