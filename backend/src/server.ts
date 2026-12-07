import { AccessToken } from 'livekit-server-sdk';
import type { Logger } from 'pino';
import type { Server as IoServer, Socket } from 'socket.io';

import type { AccountStore } from './account-store';
import type { LivekitConfig } from './config';
import type { DmSettingsStore } from './dm-settings-store';
import { GroupCallRoster } from './group-call-roster';
import type { GroupStore } from './group-store';
import type { KickVoteStore } from './kick-vote-store';
import type { MediaAuth } from './media-auth';
import type { MessageStore } from './message-store';
import type { OfflineMessageStore } from './offline-message-store';
import type { ProfileStore } from './profile-store';
import type { RateLimiterRegistry } from './rate-limiter';
import type { TombstoneStore } from './tombstone-store';
import type {
  ClientToServerEvents,
  GroupInfo,
  GroupMember,
  KickTallyPayload,
  ServerToClientEvents,
  UserId,
  UserInfo,
} from './types';
import { CONSTANTS, EVENTS, GroupId, UserId as makeUserId, SocketId } from './types';
import type { UserDirectory } from './user-directory';
import type { UserRegistry } from './user-registry';
import {
  validateCallAnswerPayload,
  validateCallEndPayload,
  validateCallIcePayload,
  validateCallOfferPayload,
  validateCallRejectPayload,
  validateDisappearingSetPayload,
  validateE2eePublicKeyPayload,
  validateGroupCallAnswerPayload,
  validateGroupCallIcePayload,
  validateGroupCallJoinPayload,
  validateGroupCallLeavePayload,
  validateGroupCallOfferPayload,
  validateGroupCallSfuTokenPayload,
  validateGroupCreatePayload,
  validateGroupHistoryPayload,
  validateGroupKickResetPayload,
  validateGroupMemberDemotePayload,
  validateGroupMemberPromotePayload,
  validateGroupMessagePayload,
  validateGroupPersistentPayload,
  validateGroupTargetPayload,
  validateGroupTopologyPayload,
  validateGroupUpdatePayload,
  validateLoginPayload,
  validateMessageDeletePayload,
  validateMessageEditPayload,
  validateMessageId,
  validateMessagePayload,
  validateMessagePinPayload,
  validateMessageReactPayload,
  validateMessageRedactPayload,
  validateMessageStarPayload,
  validateMlkemCiphertextPayload,
  validateNotifPrefsSetPayload,
  validatePollClosePayload,
  validatePollVotePayload,
  validateProfileUpdatePayload,
  validateReceiptReadPayload,
  validateRegisterPayload,
  validateTypingSendPayload,
  validateUserJoinPayload,
} from './validators';

type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
type TypedServer = IoServer<ClientToServerEvents, ServerToClientEvents>;

// Where a conversation relay goes: the DM peer, or every group member.
type Conversation =
  | { readonly kind: 'dm'; readonly peer: UserInfo }
  | { readonly kind: 'group'; readonly groupId: GroupId; readonly members: readonly GroupMember[] };

// Either the fan-out set or a rejection reason for the emitter.
type ConversationResolution =
  | { readonly conversation: Conversation; readonly reason?: undefined }
  | { readonly conversation?: undefined; readonly reason: string };

function disconnectPreviousSocket(
  io: TypedServer,
  previous: UserInfo | undefined,
  currentSocketId: SocketId,
): void {
  if (previous === undefined || previous.socketId === currentSocketId) {
    return;
  }
  io.sockets.sockets.get(String(previous.socketId))?.disconnect(true);
}

export function createServer(
  io: TypedServer,
  userRegistry: UserRegistry,
  rateLimiters: RateLimiterRegistry,
  accountStore: AccountStore,
  groupStore: GroupStore,
  userDirectory: UserDirectory,
  kickVoteStore: KickVoteStore,
  mediaAuth: MediaAuth,
  profileStore: ProfileStore,
  dmSettingsStore: DmSettingsStore,
  tombstoneStore: TombstoneStore,
  messageStore: MessageStore,
  offlineMessageStore: OfflineMessageStore,
  persistentMessageStore: import('./persistent-message-store.js').PersistentMessageStore | null,
  starredStore: import('./starred-store.js').StarredStore | null,
  notificationPrefsStore: import('./notification-prefs-store.js').NotificationPrefsStore | null,
  logger: Logger,
  livekit: LivekitConfig = { livekitUrl: null, livekitApiKey: null, livekitApiSecret: null },
): void {
  const pendingRegistrations = new Set<string>();

  // Who is currently in a mesh call, per room. SFU rooms track membership on
  // the media server, so nothing is recorded for them here.
  const groupCallRoster = new GroupCallRoster();

  // Last relayed typing event per (sender, target, active). Duplicate bursts
  // inside the debounce window collapse; keys are pruned once the map grows.
  const lastTypingSent = new Map<string, number>();

  // Presence: when each user's socket last sent any event, and when that was
  // last broadcast. Clients age users into "Active now" / idle locally, so the
  // server only pushes a light `presence:update` per user at most once per
  // PRESENCE_BROADCAST_INTERVAL_MS.
  const activityAt = new Map<string, number>();
  const presenceBroadcastAt = new Map<string, number>();

  const touchPresence = (userId: UserId): void => {
    const now = Date.now();
    activityAt.set(userId, now);
    const lastBroadcast = presenceBroadcastAt.get(userId) ?? 0;
    if (now - lastBroadcast < CONSTANTS.PRESENCE_BROADCAST_INTERVAL_MS) return;
    presenceBroadcastAt.set(userId, now);
    io.emit(EVENTS.SERVER.PRESENCE_UPDATE, { userId, lastActiveAt: now });
  };

  // Profiles exist only at emit time — the registry and group store stay free
  // of presentation fields.
  const withProfile = (user: UserInfo): UserInfo => ({
    ...user,
    lastActiveAt: activityAt.get(user.userId) ?? user.joinedAt,
    ...profileStore.resolve(user.username),
  });

  const withProfileGroup = (group: GroupInfo): GroupInfo => ({
    ...group,
    members: group.members.map((member) => ({
      ...member,
      ...profileStore.resolve(member.username),
    })),
  });

  // Roster entries only hold user ids; the group membership is the source of
  // the display name, with the registry as a fallback for a just-left member.
  const memberUsername = (group: GroupInfo, userId: UserId): string =>
    group.members.find((member) => member.userId === userId)?.username ??
    userRegistry.getUser(userId)?.username ??
    String(userId);

  // Registry entries survive a transport drop for the 30s reattach window, but
  // they must not be advertised as online while their socket is gone.
  const getConnectedUsers = (): readonly UserInfo[] =>
    userRegistry
      .getAllUsers()
      .filter((user) => io.sockets.sockets.get(String(user.socketId))?.connected === true)
      .map(withProfile);

  // Join/reconnect snapshot. Order matters: clients clear stored kick tallies
  // on active_groups, then re-receive the still-active ones.
  const sendSnapshots = (socket: TypedSocket, userId: UserId): void => {
    const userGroups = groupStore.getGroupsForUser(userId);
    socket.emit(EVENTS.SERVER.ACTIVE_GROUPS, userGroups.map(withProfileGroup));

    // Persistent rooms: replay stored messages the user may have missed.
    for (const group of userGroups) {
      if (!group.persistent) continue;
      for (const stored of messageStore.forGroup(String(group.groupId))) {
        socket.emit(EVENTS.SERVER.GROUP_MESSAGE, {
          groupId: stored.groupId,
          from: makeUserId(stored.from),
          fromUsername: stored.fromUsername,
          id: stored.id,
          ciphertexts: stored.ciphertexts,
          timestamp: stored.timestamp,
        });
      }
    }
    socket.emit(EVENTS.SERVER.USERS_DIRECTORY, userDirectory.all());
    for (const tally of kickVoteStore.activeTallies()) {
      if (groupStore.isMember(GroupId(tally.groupId), userId)) {
        socket.emit(EVENTS.SERVER.GROUP_KICK_TALLY, tally);
      }
    }
    socket.emit(EVENTS.SERVER.MEDIA_TOKEN, { token: mediaAuth.issue(userId) });

    // DM timers have no snapshot event of their own: replay every entry
    // involving this user so a restarted client relearns its timers.
    for (const entry of dmSettingsStore.forUser(userId)) {
      const peer = entry.userA.id === userId ? entry.userB : entry.userA;
      socket.emit(EVENTS.SERVER.DISAPPEARING_CHANGED, {
        seconds: entry.seconds,
        to: peer.name,
      });
    }

    // Tombstone replay: redacts the user missed while offline.
    const replayUser = userRegistry.getUser(userId);
    const replayUsername = replayUser?.username ?? '';
    for (const group of groupStore.getGroupsForUser(userId)) {
      for (const tombstone of tombstoneStore.listFor({ groupId: String(group.groupId) })) {
        socket.emit(EVENTS.SERVER.MESSAGE_DELETED, {
          from: userId,
          fromUsername: replayUsername,
          groupId: String(group.groupId),
          targetId: tombstone.messageId,
          timestamp: tombstone.timestamp,
        });
      }
    }
    // DM tombstones where this user is the recipient peer.
    for (const tombstone of tombstoneStore.listFor()) {
      if (tombstone.groupId !== undefined) continue;
      if (tombstone.to !== replayUsername) continue;
      socket.emit(EVENTS.SERVER.MESSAGE_DELETED, {
        from: userId,
        fromUsername: replayUsername,
        to: tombstone.to,
        targetId: tombstone.messageId,
        timestamp: tombstone.timestamp,
      });
    }
  };

  // Replays DMs queued while the recipient was offline (Discord-style
  // offline delivery). takeFor deletes as it reads, so each queued message
  // is delivered exactly once — a second login gets nothing.
  const flushOfflineMessages = (socket: TypedSocket, username: string): void => {
    for (const queued of offlineMessageStore.takeFor(username)) {
      socket.emit(EVENTS.SERVER.PRIVATE_MESSAGE, {
        from: makeUserId(queued.from),
        fromUsername: queued.fromUsername,
        to: makeUserId(queued.to),
        toUsername: queued.toUsername,
        id: queued.id,
        ciphertext: queued.ciphertext,
        iv: queued.iv,
        timestamp: queued.timestamp,
      });
    }
  };

  // Membership is read when this runs, so cancellation tallies still reach the
  // target before removal while pass/expiry tallies skip already-removed users.
  const broadcastTally = (groupId: GroupId, payload: KickTallyPayload): void => {
    const group = groupStore.getGroup(groupId);
    if (group === undefined) return;
    for (const member of group.members) {
      io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_KICK_TALLY, payload);
    }
  };

  kickVoteStore.onExpired = (groupId, target, tally) => {
    logger.info({ groupId, username: target }, 'kick vote expired');
    broadcastTally(groupId, { ...tally, status: 'expired' });
  };

  // Tier-1 events address either a DM peer or a group. Zod has already
  // enforced exactly-one-target, so this only maps that target onto a
  // fan-out set or a rejection reason for the emitter.
  const resolveConversation = (
    sender: UserInfo,
    target: { readonly to?: string | undefined; readonly groupId?: string | undefined },
  ): ConversationResolution => {
    if (target.groupId !== undefined) {
      const group = groupStore.getGroup(GroupId(target.groupId));
      if (group === undefined) {
        return { reason: 'Group not found' };
      }
      if (!group.members.some((member) => member.userId === sender.userId)) {
        return { reason: 'Not a group member' };
      }
      return {
        conversation: { kind: 'group', groupId: GroupId(target.groupId), members: group.members },
      };
    }
    if (target.to !== undefined) {
      const peer = userRegistry.getUserByUsername(target.to);
      if (peer !== undefined) {
        return { conversation: { kind: 'dm', peer } };
      }
      return { reason: 'User not found' };
    }
    return { reason: 'No conversation target' };
  };

  // The relay scope mirrors the request target: the DM peer's username or
  // the group id, never both.
  const scopeOf = (conversation: Conversation): { to: string } | { groupId: string } =>
    conversation.kind === 'dm'
      ? { to: conversation.peer.username }
      : { groupId: String(conversation.groupId) };

  const scopeKey = (conversation: Conversation): string =>
    conversation.kind === 'dm' ? conversation.peer.username : String(conversation.groupId);

  // Relay an event to everyone in the conversation except the emitter. Rooms
  // only hold connected sockets, so an offline peer or member simply receives
  // nothing — relays are dropped silently, never delivery_failed.
  function fanOutExceptSender(
    senderId: UserId,
    conversation: Conversation,
    emitToRoom: (room: string) => void,
  ): void {
    if (conversation.kind === 'dm') {
      emitToRoom(String(conversation.peer.userId));
      return;
    }
    for (const member of conversation.members) {
      if (member.userId === senderId) continue;
      emitToRoom(String(member.userId));
    }
  }

  io.on('connection', (socket: TypedSocket) => {
    // Any packet from an authenticated socket counts as activity; the emit is
    // throttled inside touchPresence.
    socket.use((_event, next) => {
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender !== undefined) touchPresence(sender.userId);
      next();
    });

    socket.on(EVENTS.CLIENT.USER_JOIN, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateUserJoinPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const { username } = valResult.data;
      if (pendingRegistrations.has(username) || accountStore.usernameExists(username)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'username taken' });
        return;
      }

      const currentSocketId = SocketId(socket.id);
      const previous = userRegistry.getUserByUsername(username);
      const userInfo = userRegistry.addUser(username, currentSocketId);
      if (userInfo === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'username taken' });
        return;
      }
      userDirectory.rememberGuest(username);

      disconnectPreviousSocket(io, previous, currentSocketId);

      socket.join(String(userInfo.userId));
      io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
      socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
      sendSnapshots(socket, userInfo.userId);
      flushOfflineMessages(socket, userInfo.username);

      logger.info({ userId: userInfo.userId, username: userInfo.username }, 'user joined');
    });

    socket.on(EVENTS.CLIENT.USER_REGISTER, async (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
          kind: 'register_error',
          reason: 'rate_limited',
        });
        return;
      }

      const valResult = validateRegisterPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
          kind: 'register_error',
          reason: 'validation_failed',
        });
        return;
      }

      const username = valResult.data.username;
      if (
        pendingRegistrations.has(username) ||
        userRegistry.getUserByUsername(username) !== undefined
      ) {
        socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
          kind: 'register_error',
          reason: 'username_taken',
        });
        return;
      }

      pendingRegistrations.add(username);
      try {
        const currentSocketId = SocketId(socket.id);
        const previous = userRegistry.getUserByUsername(username);

        const result = await accountStore.createAccount(
          username,
          valResult.data.password,
          valResult.data.pin,
        );

        if (result.kind === 'register_error') {
          socket.emit(EVENTS.SERVER.REGISTER_ERROR, result);
          return;
        }

        const userInfo = userRegistry.registerSocket(
          result.userId,
          result.username,
          currentSocketId,
        );
        if (userInfo === undefined) {
          socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
            kind: 'register_error',
            reason: 'username_taken',
          });
          return;
        }

        disconnectPreviousSocket(io, previous, currentSocketId);

        socket.join(String(result.userId));
        io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
        socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
        sendSnapshots(socket, result.userId);
        socket.emit(EVENTS.SERVER.REGISTER_SUCCESS, result);
        flushOfflineMessages(socket, result.username);

        logger.info({ userId: result.userId, username: result.username }, 'user registered');
      } catch {
        socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
          kind: 'register_error',
          reason: 'internal_error',
        });
      } finally {
        pendingRegistrations.delete(username);
      }
    });

    socket.on(EVENTS.CLIENT.USER_LOGIN, async (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.LOGIN_ERROR, {
          kind: 'login_error',
          reason: 'rate_limited',
        });
        return;
      }

      const valResult = validateLoginPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.LOGIN_ERROR, {
          kind: 'login_error',
          reason: 'validation_failed',
        });
        return;
      }

      try {
        const result = await accountStore.authenticate(
          valResult.data.username,
          valResult.data.password,
          valResult.data.pin,
        );

        if (result.kind === 'login_error') {
          socket.emit(EVENTS.SERVER.LOGIN_ERROR, result);
          return;
        }

        const currentSocketId = SocketId(socket.id);
        const previous = userRegistry.getUserByUsername(result.username);

        const userInfo = userRegistry.registerSocket(
          result.userId,
          result.username,
          currentSocketId,
        );
        if (userInfo === undefined) {
          socket.emit(EVENTS.SERVER.LOGIN_ERROR, {
            kind: 'login_error',
            reason: 'invalid_credentials',
          });
          return;
        }

        disconnectPreviousSocket(io, previous, currentSocketId);

        socket.join(String(result.userId));
        io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
        socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
        sendSnapshots(socket, result.userId);
        socket.emit(EVENTS.SERVER.LOGIN_SUCCESS, result);
        flushOfflineMessages(socket, result.username);

        logger.info({ userId: result.userId, username: result.username }, 'user logged in');
      } catch {
        socket.emit(EVENTS.SERVER.LOGIN_ERROR, {
          kind: 'login_error',
          reason: 'internal_error',
        });
      }
    });

    socket.on(EVENTS.CLIENT.MESSAGE_SEND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMessagePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) {
        return;
      }

      const target = userRegistry.getUserByUsername(valResult.data.to);

      if (target !== undefined) {
        const targetSocketId = String(target.socketId);
        const targetSocket = io.sockets.sockets.get(targetSocketId);
        if (targetSocket?.connected) {
          const message = {
            from: sender.userId,
            fromUsername: sender.username,
            to: target.userId,
            toUsername: target.username,
            id: valResult.data.id,
            ciphertext: valResult.data.ciphertext,
            iv: valResult.data.iv,
            timestamp: Date.now(),
          };
          io.to(String(target.userId)).emit(EVENTS.SERVER.PRIVATE_MESSAGE, message);
          socket.emit(EVENTS.SERVER.PRIVATE_MESSAGE, message);
          return;
        }
      }

      // The peer is offline (or not in the registry): queue the opaque
      // ciphertext for their next session instead of failing the send —
      // but only for usernames the directory actually knows.
      const resolved = userDirectory.resolve(valResult.data.to);
      if (resolved === undefined) {
        socket.emit(EVENTS.SERVER.DELIVERY_FAILED, {
          delivered: false as const,
          reason: 'user_not_found' as const,
          to: valResult.data.to,
        });
        return;
      }

      const queuedMessage = {
        from: sender.userId,
        fromUsername: sender.username,
        to: makeUserId(resolved.userId),
        toUsername: resolved.username,
        id: valResult.data.id,
        ciphertext: valResult.data.ciphertext,
        iv: valResult.data.iv,
        timestamp: Date.now(),
      };
      offlineMessageStore.enqueue({
        id: queuedMessage.id,
        from: String(queuedMessage.from),
        fromUsername: queuedMessage.fromUsername,
        to: String(queuedMessage.to),
        toUsername: queuedMessage.toUsername,
        ciphertext: queuedMessage.ciphertext,
        iv: queuedMessage.iv,
        timestamp: queuedMessage.timestamp,
      });
      // Echo to the sender so their conversation shows the message as sent;
      // the recipient receives it from the queue on their next session.
      socket.emit(EVENTS.SERVER.PRIVATE_MESSAGE, queuedMessage);
    });

    socket.on(EVENTS.CLIENT.E2EE_PUBLIC_KEY, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateE2eePublicKeyPayload(payload);
      if (!valResult.success) {
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) {
        return;
      }

      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) {
        return;
      }

      const relay = {
        from: sender.userId,
        fromUsername: sender.username,
        publicKey: valResult.data.publicKey,
        mlkemPublicKey: valResult.data.mlkemPublicKey,
      };

      io.to(String(target.userId)).emit(EVENTS.SERVER.E2EE_PUBLIC_KEY, relay);
    });

    socket.on(EVENTS.CLIENT.E2EE_MLKEM_CT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMlkemCiphertextPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.E2EE_MLKEM_CT, {
        from: sender.userId,
        fromUsername: sender.username,
        ciphertext: valResult.data.ciphertext,
      });
    });

    // ── Tier-8 call signaling (relay only; media is peer-to-peer) ──
    socket.on(EVENTS.CLIENT.CALL_OFFER, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateCallOfferPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.CALL_OFFER, {
        from: sender.userId,
        fromUsername: sender.username,
        sdp: valResult.data.sdp,
      });
    });

    socket.on(EVENTS.CLIENT.CALL_ANSWER, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateCallAnswerPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.CALL_ANSWER, {
        from: sender.userId,
        fromUsername: sender.username,
        sdp: valResult.data.sdp,
      });
    });

    socket.on(EVENTS.CLIENT.CALL_ICE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateCallIcePayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.CALL_ICE, {
        from: sender.userId,
        fromUsername: sender.username,
        candidate: valResult.data.candidate,
      });
    });

    socket.on(EVENTS.CLIENT.CALL_END, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateCallEndPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.CALL_END, {
        from: sender.userId,
        fromUsername: sender.username,
      });
    });

    socket.on(EVENTS.CLIENT.CALL_REJECT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateCallRejectPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      io.to(String(target.userId)).emit(EVENTS.SERVER.CALL_REJECT, {
        from: sender.userId,
        fromUsername: sender.username,
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_CREATE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.GROUP_CREATED_ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCreatePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.GROUP_CREATED_ERROR, {
          message: valResult.errors.join(', '),
        });
        return;
      }

      const creator = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (creator === undefined) return;

      const invitees = [...new Set(valResult.data.members)].filter((u) => u !== creator.username);
      const unknown = invitees.filter((u) => userDirectory.resolve(u) === undefined);
      if (unknown.length > 0) {
        socket.emit(EVENTS.SERVER.GROUP_CREATED_ERROR, {
          message: `Unknown members: ${unknown.join(', ')}`,
        });
        return;
      }

      const group = groupStore.createGroup(
        valResult.data.name,
        creator,
        valResult.data.description,
        valResult.data.persistent,
        valResult.data.topology,
      );

      for (const invitee of invitees) {
        const resolved = userDirectory.resolve(invitee);
        if (resolved === undefined) continue;
        groupStore.addGroupMember(group.groupId, makeUserId(resolved.userId), resolved.username);
      }

      const updated = groupStore.getGroup(group.groupId);
      if (updated === undefined) return;

      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }

      logger.info({ groupId: group.groupId, name: group.name }, 'group created');
    });

    socket.on(EVENTS.CLIENT.GROUP_UPDATE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupUpdatePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }
      if (resolved.conversation.kind !== 'group') return;

      const senderMember = resolved.conversation.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can update group info' });
        return;
      }

      const updated = groupStore.updateGroup(GroupId(valResult.data.groupId), {
        name: valResult.data.name,
        description: valResult.data.description,
      });
      if (updated === undefined) return;

      // Full-state apply to every member including the actor: clients replace
      // both fields and skip optimistic updates.
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_UPDATED, {
          groupId: valResult.data.groupId,
          name: updated.name,
          description: updated.description,
          topology: updated.topology,
          u: sender.username,
          timestamp: Date.now(),
        });
      }

      logger.info({ groupId: updated.groupId, name: updated.name }, 'group updated');
    });

    socket.on(EVENTS.CLIENT.GROUP_MEMBER_ADD, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupTargetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }

      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can add members' });
        return;
      }

      const { username } = valResult.data;
      if (group.members.some((m) => m.username === username)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is already a member' });
        return;
      }

      if (group.members.length >= CONSTANTS.MAX_GROUP_MEMBERS) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group is full' });
        return;
      }

      const resolved = userDirectory.resolve(username);
      if (resolved === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: `Unknown user: ${username}` });
        return;
      }

      const added = groupStore.addGroupMember(
        groupId,
        makeUserId(resolved.userId),
        resolved.username,
      );
      if (!added) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is already a member' });
        return;
      }

      const updated = groupStore.getGroup(groupId);
      if (updated === undefined) return;

      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }

      const tally = kickVoteStore.getTally(groupId);
      if (tally !== undefined) {
        io.to(String(resolved.userId)).emit(EVENTS.SERVER.GROUP_KICK_TALLY, tally);
      }

      logger.info({ groupId, username }, 'group member added');
    });

    socket.on(EVENTS.CLIENT.GROUP_MEMBER_REMOVE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupTargetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }

      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can remove members' });
        return;
      }

      const { username } = valResult.data;
      const target = group.members.find((m) => m.username === username);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is not a group member' });
        return;
      }

      if (target.userId === group.createdBy) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'The group creator cannot be removed' });
        return;
      }

      // A vote on the departing member dies with them: announce the
      // cancellation first so clients drop the tally before the removal.
      const doomedTally = kickVoteStore.getTally(groupId);
      if (doomedTally !== undefined && doomedTally.username === username) {
        kickVoteStore.cancel(groupId);
        broadcastTally(groupId, { ...doomedTally, status: 'expired' });
      }

      groupStore.removeGroupMember(groupId, target.userId);

      if (kickVoteStore.dropVoter(groupId, username)) {
        const shrunkTally = kickVoteStore.getTally(groupId);
        if (shrunkTally !== undefined) {
          broadcastTally(groupId, shrunkTally);
        }
      }

      const updated = groupStore.getGroup(groupId);
      if (updated === undefined) return;

      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }
      io.to(String(target.userId)).emit(EVENTS.SERVER.GROUP_MEMBER_REMOVED, {
        groupId: valResult.data.groupId,
        username,
        reason: 'removed',
      });

      logger.info({ groupId, username }, 'group member removed');
    });

    socket.on(EVENTS.CLIENT.GROUP_KICK_VOTE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupTargetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }

      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Not a group member' });
        return;
      }

      const { username } = valResult.data;
      const target = group.members.find((m) => m.username === username);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is not a group member' });
        return;
      }

      if (username === sender.username) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You cannot vote to kick yourself' });
        return;
      }

      if (target.userId === group.createdBy) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'The group creator cannot be kicked' });
        return;
      }

      const existing = kickVoteStore.getTally(groupId);
      let tally: KickTallyPayload;
      if (existing === undefined) {
        tally = kickVoteStore.start(groupId, username, group.members.length, sender.username);
      } else {
        if (existing.username !== username) {
          socket.emit(EVENTS.SERVER.ERROR, { message: 'A vote is already in progress' });
          return;
        }
        if (existing.votes.includes(sender.username)) {
          return;
        }
        const next = kickVoteStore.addVoter(groupId, sender.username);
        if (next === undefined) return;
        tally = next;
      }

      if (tally.votes.length >= tally.required) {
        kickVoteStore.cancel(groupId);
        broadcastTally(groupId, { ...tally, status: 'passed' });
        groupStore.removeGroupMember(groupId, target.userId);

        const updated = groupStore.getGroup(groupId);
        if (updated !== undefined) {
          for (const member of updated.members) {
            io.to(String(member.userId)).emit(
              EVENTS.SERVER.GROUP_CREATED,
              withProfileGroup(updated),
            );
          }
        }
        io.to(String(target.userId)).emit(EVENTS.SERVER.GROUP_MEMBER_REMOVED, {
          groupId: valResult.data.groupId,
          username,
          reason: 'kicked',
        });

        logger.info({ groupId, username }, 'group member kicked by vote');
        return;
      }

      broadcastTally(groupId, tally);
    });

    socket.on(EVENTS.CLIENT.GROUP_MESSAGE_SEND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED, {
          message: 'Rate limit exceeded',
        });
        return;
      }

      // Spec A: a malformed id takes the message_rejected path on both send
      // events, ahead of the group-specific validation errors below.
      const idResult = validateMessageId((payload as { readonly id?: unknown } | undefined)?.id);
      if (!idResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
          reason: idResult.errors.join(', '),
        });
        return;
      }

      const valResult = validateGroupMessagePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED, {
          message: valResult.errors.join(', '),
        });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      if (!groupStore.isMember(groupId, sender.userId)) {
        socket.emit(EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED, {
          message: 'Not a group member',
        });
        return;
      }

      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED, { message: 'Group not found' });
        return;
      }

      const message = {
        groupId: valResult.data.groupId,
        from: sender.userId,
        fromUsername: sender.username,
        id: valResult.data.id,
        ciphertexts: valResult.data.ciphertexts,
        timestamp: Date.now(),
      };

      // Persistent rooms: store the ciphertext payload server-side so it can
      // be replayed to members who rejoin (Tier-7). E2EE preserved — the
      // server only holds opaque ciphertexts.
      if (group.persistent) {
        messageStore.store({
          id: message.id,
          groupId: message.groupId,
          from: message.from,
          fromUsername: message.fromUsername,
          ciphertexts: message.ciphertexts,
          timestamp: message.timestamp,
        });
      }

      for (const member of group.members) {
        if (member.userId === sender.userId) continue;
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_MESSAGE, message);
      }
      socket.emit(EVENTS.SERVER.GROUP_MESSAGE, message);
    });

    socket.on(EVENTS.CLIENT.TYPING_SEND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateTypingSendPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }
      const conversation = resolved.conversation;

      // Collapse duplicate bursts for the same sender/target/active flag; the
      // debounce is best-effort and clients re-send every 4 s regardless.
      const now = Date.now();
      const key = `${sender.username}|${scopeKey(conversation)}|${valResult.data.active}`;
      const lastSent = lastTypingSent.get(key);
      if (lastSent !== undefined && now - lastSent < CONSTANTS.TYPING_DEBOUNCE_MS) {
        return;
      }
      if (lastTypingSent.size > 1000) {
        for (const [staleKey, sentAt] of lastTypingSent) {
          if (now - sentAt >= CONSTANTS.TYPING_DEBOUNCE_MS) lastTypingSent.delete(staleKey);
        }
      }
      lastTypingSent.set(key, now);

      fanOutExceptSender(sender.userId, conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.TYPING_CHANGED, {
          from: sender.userId,
          fromUsername: sender.username,
          ...scopeOf(conversation),
          active: valResult.data.active,
        });
      });
    });

    socket.on(EVENTS.CLIENT.RECEIPT_READ, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateReceiptReadPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'User not found' });
        return;
      }

      // DM only: the receipt lands in the peer's room and never echoes back to
      // the sender; an offline peer's room is empty, so it drops silently.
      io.to(String(target.userId)).emit(EVENTS.SERVER.RECEIPT_READ, {
        from: sender.userId,
        fromUsername: sender.username,
        upTo: valResult.data.upTo,
      });
    });

    socket.on(EVENTS.CLIENT.MESSAGE_REACT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMessageReactPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.MESSAGE_REACTED, {
          from: sender.userId,
          fromUsername: sender.username,
          ...scopeOf(resolved.conversation),
          targetId: valResult.data.targetId,
          emoji: valResult.data.emoji,
          active: valResult.data.active,
          timestamp: Date.now(),
        });
      });
    });

    socket.on(EVENTS.CLIENT.MESSAGE_EDIT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMessageEditPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.MESSAGE_EDITED, {
          from: sender.userId,
          fromUsername: sender.username,
          ...scopeOf(resolved.conversation),
          targetId: valResult.data.targetId,
          ciphertext: valResult.data.ciphertext,
          iv: valResult.data.iv,
          timestamp: Date.now(),
        });
      });
    });

    socket.on(EVENTS.CLIENT.MESSAGE_DELETE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMessageDeletePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.MESSAGE_DELETED, {
          from: sender.userId,
          fromUsername: sender.username,
          ...scopeOf(resolved.conversation),
          targetId: valResult.data.targetId,
          timestamp: Date.now(),
        });
      });
    });

    socket.on(EVENTS.CLIENT.MESSAGE_PIN, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateMessagePinPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      // Pins are stored nowhere: the relay is the state, so the gate rides
      // message_rejected for the actor's optimistic rollback.
      if (resolved.conversation.kind === 'group') {
        const senderMember = resolved.conversation.members.find((m) => m.userId === sender.userId);
        if (senderMember?.isAdmin !== true) {
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: 'Only admins can pin messages',
          });
          return;
        }
      }

      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.MESSAGE_PINNED, {
          targetId: valResult.data.targetId,
          pinned: valResult.data.pinned,
          u: sender.username,
          ...scopeOf(resolved.conversation),
        });
      });
    });

    socket.on(EVENTS.CLIENT.POLL_VOTE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validatePollVotePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      // Poll definitions live inside the ciphertext, so the server relays the
      // vote blindly — no poll existence check, clients drop unknown pollIds.
      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.POLL_VOTED, {
          pollId: valResult.data.pollId,
          option: valResult.data.option,
          u: sender.username,
          ...scopeOf(resolved.conversation),
        });
      });
    });

    socket.on(EVENTS.CLIENT.POLL_CLOSE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validatePollClosePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }

      // No server-side authorship check on close — ciphertext is opaque, so
      // clients apply poll:closed only when u matches the poll author.
      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.POLL_CLOSED, {
          pollId: valResult.data.pollId,
          u: sender.username,
          ...scopeOf(resolved.conversation),
        });
      });
    });

    socket.on(EVENTS.CLIENT.DISAPPEARING_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateDisappearingSetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }
      const conversation = resolved.conversation;
      const seconds = valResult.data.seconds;

      if (conversation.kind === 'group') {
        const senderMember = conversation.members.find((m) => m.userId === sender.userId);
        if (senderMember?.isAdmin !== true) {
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: 'Only admins can change disappearing messages',
          });
          return;
        }
        groupStore.setDisappearing(conversation.groupId, seconds);
      } else {
        dmSettingsStore.set(
          { id: sender.userId, name: sender.username },
          { id: conversation.peer.userId, name: conversation.peer.username },
          seconds,
        );
      }

      // The actor applies the timer optimistically; a rejection rolls back.
      fanOutExceptSender(sender.userId, conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.DISAPPEARING_CHANGED, {
          seconds,
          u: sender.username,
          ...scopeOf(conversation),
        });
      });
    });

    socket.on(EVENTS.CLIENT.PROFILE_UPDATE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateProfileUpdatePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      profileStore.set(sender.username, {
        displayName: valResult.data.displayName,
        status: valResult.data.status,
      });

      // Profiles are global: every active session, including the editor,
      // picks up the new fields immediately.
      io.emit(EVENTS.SERVER.PROFILE_UPDATED, {
        username: sender.username,
        displayName: valResult.data.displayName,
        status: valResult.data.status,
      });

      logger.info({ username: sender.username }, 'profile updated');
    });

    // ── Tier-4: promote / demote ──────────────────────────────────────
    socket.on(EVENTS.CLIENT.GROUP_MEMBER_PROMOTE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupMemberPromotePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can promote or demote members' });
        return;
      }
      const { username } = valResult.data;
      const target = group.members.find((m) => m.username === username);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is not a group member' });
        return;
      }
      if (target.userId === group.createdBy) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can promote or demote members' });
        return;
      }
      const updated = groupStore.setMemberAdmin(groupId, username, true);
      if (updated === undefined) return;
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_UPDATED, {
          groupId: valResult.data.groupId,
          name: updated.name,
          description: updated.description,
          topology: updated.topology,
          u: sender.username,
          timestamp: Date.now(),
        });
      }
      io.to(String(target.userId)).emit(EVENTS.SERVER.NOTICE, {
        message: `You are now an admin of ${updated.name}`,
      });
      logger.info({ groupId, username }, 'group member promoted');
    });

    socket.on(EVENTS.CLIENT.GROUP_MEMBER_DEMOTE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupMemberDemotePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can promote or demote members' });
        return;
      }
      const { username } = valResult.data;
      const target = group.members.find((m) => m.username === username);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is not a group member' });
        return;
      }
      if (target.userId === group.createdBy) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can promote or demote members' });
        return;
      }
      const updated = groupStore.setMemberAdmin(groupId, username, false);
      if (updated === undefined) return;
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_UPDATED, {
          groupId: valResult.data.groupId,
          name: updated.name,
          description: updated.description,
          topology: updated.topology,
          u: sender.username,
          timestamp: Date.now(),
        });
      }
      io.to(String(target.userId)).emit(EVENTS.SERVER.NOTICE, {
        message: `You are no longer an admin of ${updated.name}`,
      });
      logger.info({ groupId, username }, 'group member demoted');
    });

    // ── Tier-4: redact (delete others' messages) ─────────────────────
    socket.on(EVENTS.CLIENT.MESSAGE_REDACT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateMessageRedactPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const resolved = resolveConversation(sender, valResult.data);
      if (resolved.reason !== undefined) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: resolved.reason });
        return;
      }
      if (resolved.conversation.kind === 'group') {
        const senderMember = resolved.conversation.members.find((m) => m.userId === sender.userId);
        if (senderMember?.isAdmin !== true) {
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: "Only admins can delete others' messages",
          });
          return;
        }
      } else {
        // DM: only the two participants; redacting others' messages requires
        // admin — DMs have no admin, so only the sender can delete own.
        if (resolved.conversation.peer.userId !== sender.userId) {
          // allow only if sender is one of the two; redact of peer's own msg
          // in DM requires admin — none exists, so reject.
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: "Only admins can delete others' messages",
          });
          return;
        }
      }

      const tombstoneEntry: {
        messageId: string;
        timestamp: number;
        groupId?: string;
        to?: string;
      } = {
        messageId: valResult.data.targetId,
        timestamp: Date.now(),
      };
      if (resolved.conversation.kind === 'group')
        tombstoneEntry.groupId = String(resolved.conversation.groupId);
      else tombstoneEntry.to = resolved.conversation.peer.username;
      tombstoneStore.create(tombstoneEntry);

      fanOutExceptSender(sender.userId, resolved.conversation, (room) => {
        io.to(room).emit(EVENTS.SERVER.MESSAGE_DELETED, {
          from: sender.userId,
          fromUsername: sender.username,
          ...scopeOf(resolved.conversation),
          targetId: valResult.data.targetId,
          timestamp: Date.now(),
        });
      });
      // Also notify the actor (message:delete fanOutExceptSender skips sender).
      socket.emit(EVENTS.SERVER.MESSAGE_DELETED, {
        from: sender.userId,
        fromUsername: sender.username,
        ...scopeOf(resolved.conversation),
        targetId: valResult.data.targetId,
        timestamp: Date.now(),
      });
    });

    // ── Tier-4: vote-kick reset (admin veto) ──────────────────────────
    socket.on(EVENTS.CLIENT.GROUP_KICK_RESET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupKickResetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can promote or demote members' });
        return;
      }
      const cancelled = kickVoteStore.cancel(groupId);
      if (cancelled) {
        broadcastTally(groupId, {
          groupId: String(groupId),
          username: '',
          votes: [],
          required: 0,
          expiresAt: Date.now(),
          status: 'expired',
        } as KickTallyPayload);
      }
      logger.info({ groupId }, 'kick vote reset');
    });

    // ── Group call topology + mesh signaling ─────────────────────────
    socket.on(EVENTS.CLIENT.GROUP_TOPOLOGY, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupTopologyPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }

      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, {
          message: 'Only admins can change the call topology',
        });
        return;
      }

      const updated = groupStore.updateGroup(groupId, { topology: valResult.data.topology });
      if (updated === undefined) return;

      // Full-state apply, same as group:update: every member replaces the
      // room metadata so the new topology shows up without a refetch.
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_UPDATED, {
          groupId: valResult.data.groupId,
          name: updated.name,
          description: updated.description,
          topology: updated.topology,
          u: sender.username,
          timestamp: Date.now(),
        });
      }

      // The notice spells out the security trade-off; it follows the room's
      // resulting topology, so both switch directions read naturally.
      const notice =
        updated.topology === 'sfu'
          ? 'Call topology switched to SFU: the server now forwards audio and video between participants (less secure than mesh).'
          : 'Call topology switched to mesh: calls are now direct and end-to-end encrypted (an upgrade from SFU).';
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.NOTICE, { message: notice });
      }

      logger.info({ groupId, topology: updated.topology }, 'group topology updated');
    });

    socket.on(EVENTS.CLIENT.GROUP_PERSISTENT_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupPersistentPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      const senderMember = group.members.find((m) => m.userId === sender.userId);
      if (senderMember?.isAdmin !== true) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can change persistence' });
        return;
      }
      if (persistentMessageStore === null) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Persistence is disabled on this server.' });
        return;
      }
      const persistent = valResult.data.persistent;
      // Host policy: respect allowGroupPersistence.
      // (Config check is done at startup; store non-null implies allowed.)
      groupStore.updateGroup(groupId, { persistent });
      persistentMessageStore.setSettings(groupId, persistent, sender.username);

      const updated = groupStore.getGroup(groupId);
      if (updated === undefined) return;
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_UPDATED, {
          groupId: String(groupId),
          name: updated.name,
          description: updated.description,
          topology: updated.topology,
          persistent: updated.persistent,
          u: sender.username,
          timestamp: Date.now(),
        });
      }
      io.to(String(sender.userId)).emit(EVENTS.SERVER.NOTICE, {
        message: persistent
          ? 'Persistence enabled: messages in this room will survive server restarts.'
          : 'Persistence disabled: this room is now ephemeral.',
      });
      logger.info({ groupId, persistent }, 'group persistence updated');
    });

    socket.on(EVENTS.CLIENT.GROUP_HISTORY, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupHistoryPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined || !group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (persistentMessageStore === null || !persistentMessageStore.isPersistent(groupId)) {
        socket.emit(EVENTS.SERVER.GROUP_HISTORY_RESULT, {
          groupId: String(groupId),
          messages: [],
        });
        return;
      }
      const since = valResult.data.since ?? 0;
      const messages = persistentMessageStore.forGroup(groupId, since);
      socket.emit(EVENTS.SERVER.GROUP_HISTORY_RESULT, {
        groupId: String(groupId),
        messages: messages.map((m) => ({
          groupId: String(groupId),
          id: m.id,
          from: m.from,
          fromUsername: m.fromUsername,
          ciphertexts: m.ciphertexts,
          timestamp: m.timestamp,
          expiresAt: m.expiresAt,
        })),
      });
    });

    socket.on(EVENTS.CLIENT.MESSAGE_STAR, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateMessageStarPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (starredStore === null) return;

      if (valResult.data.starred) {
        starredStore.star(sender.userId, valResult.data.messageId, valResult.data.conversationKey);
      } else {
        starredStore.unstar(sender.userId, valResult.data.messageId);
      }
    });

    socket.on(EVENTS.CLIENT.STARRED_LIST, () => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (starredStore === null) {
        socket.emit(EVENTS.SERVER.STARRED_RESULT, { ids: [] });
        return;
      }
      const entries = starredStore.list(sender.userId);
      socket.emit(EVENTS.SERVER.STARRED_RESULT, {
        ids: entries.map((e) => e.messageId),
      });
    });

    socket.on(EVENTS.CLIENT.NOTIF_PREFS_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateNotifPrefsSetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (notificationPrefsStore === null) return;
      notificationPrefsStore.set(
        sender.userId,
        valResult.data.conversationKey,
        valResult.data.muted,
        valResult.data.mentionOnly,
      );
    });

    socket.on(EVENTS.CLIENT.NOTIF_PREFS_GET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const conversationKey = (payload as { conversationKey?: string })?.conversationKey ?? '';
      if (notificationPrefsStore === null) {
        socket.emit(EVENTS.SERVER.NOTIF_PREFS_RESULT, {
          conversationKey,
          muted: false,
          mentionOnly: false,
        });
        return;
      }
      const pref = notificationPrefsStore.get(sender.userId, conversationKey);
      socket.emit(EVENTS.SERVER.NOTIF_PREFS_RESULT, {
        conversationKey: pref.conversationKey,
        muted: pref.muted,
        mentionOnly: pref.mentionOnly,
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_JOIN, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallJoinPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }
      if (group.topology !== 'mesh') {
        socket.emit(EVENTS.SERVER.ERROR, { message: "This room's calls go through the SFU." });
        return;
      }

      const peers = groupCallRoster.participants(groupId);
      if (peers.includes(sender.userId)) {
        // A repeated join is a reconnect, not a second participant: refresh
        // the joiner's roster without re-announcing them.
        socket.emit(EVENTS.SERVER.GROUP_CALL_ROSTER, {
          groupId: String(groupId),
          peers: peers
            .filter((peerId) => peerId !== sender.userId)
            .map((peerId) => ({ userId: peerId, username: memberUsername(group, peerId) })),
        });
        return;
      }
      if (groupCallRoster.size(groupId) >= CONSTANTS.MAX_MESH_CALL_PARTICIPANTS) {
        socket.emit(EVENTS.SERVER.ERROR, {
          message:
            'This mesh call is full (6 participants max). Ask a group admin to switch this room to SFU for larger calls.',
        });
        return;
      }

      groupCallRoster.add(groupId, sender.userId);
      socket.emit(EVENTS.SERVER.GROUP_CALL_ROSTER, {
        groupId: String(groupId),
        peers: peers.map((peerId) => ({
          userId: peerId,
          username: memberUsername(group, peerId),
        })),
      });

      // Everyone else learns about the new participant so their UI can show
      // the indicator; only clients already in the call answer with offers.
      for (const member of group.members) {
        if (member.userId === sender.userId) continue;
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_JOINED, {
          groupId: String(groupId),
          from: sender.userId,
          fromUsername: sender.username,
        });
      }

      logger.info({ groupId, userId: sender.userId }, 'group call joined');
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_LEAVE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallLeavePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }

      if (!groupCallRoster.remove(groupId, sender.userId)) return;

      for (const member of group.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_LEFT, {
          groupId: String(groupId),
          from: sender.userId,
          fromUsername: sender.username,
        });
      }

      logger.info({ groupId, userId: sender.userId }, 'group call left');
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_OFFER, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallOfferPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }

      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;

      io.to(String(target.userId)).emit(EVENTS.SERVER.GROUP_CALL_OFFER, {
        groupId: String(groupId),
        from: sender.userId,
        fromUsername: sender.username,
        sdp: valResult.data.sdp,
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_ANSWER, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallAnswerPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }

      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;

      io.to(String(target.userId)).emit(EVENTS.SERVER.GROUP_CALL_ANSWER, {
        groupId: String(groupId),
        from: sender.userId,
        fromUsername: sender.username,
        sdp: valResult.data.sdp,
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_ICE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallIcePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group not found' });
        return;
      }
      if (!group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }

      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;

      io.to(String(target.userId)).emit(EVENTS.SERVER.GROUP_CALL_ICE, {
        groupId: String(groupId),
        from: sender.userId,
        fromUsername: sender.username,
        candidate: valResult.data.candidate,
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_SFU_TOKEN, async (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupCallSfuTokenPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }

      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.groupId);
      const group = groupStore.getGroup(groupId);
      if (group === undefined || !group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'You are not a member of this group' });
        return;
      }
      if (group.topology !== 'sfu') {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'This room uses mesh calls.' });
        return;
      }
      if (
        livekit.livekitUrl === null ||
        livekit.livekitApiKey === null ||
        livekit.livekitApiSecret === null
      ) {
        socket.emit(EVENTS.SERVER.ERROR, {
          message: 'SFU calls are not configured on this server.',
        });
        return;
      }

      try {
        // Identity stays the opaque userId (LiveKit advises against PII there);
        // the human-readable username rides along as the display name.
        const token = new AccessToken(livekit.livekitApiKey, livekit.livekitApiSecret, {
          identity: String(sender.userId),
          name: sender.username,
          ttl: '1h',
        });
        token.addGrant({
          room: `group_${groupId}`,
          roomJoin: true,
          canPublish: true,
          canSubscribe: true,
        });
        const jwt = await token.toJwt();
        socket.emit(EVENTS.SERVER.GROUP_CALL_SFU_CREDENTIALS, {
          groupId: String(groupId),
          url: livekit.livekitUrl,
          token: jwt,
        });
        logger.info({ groupId }, 'sfu token issued');
      } catch (err) {
        logger.error({ groupId, err }, 'sfu token mint failed');
        socket.emit(EVENTS.SERVER.ERROR, {
          message: 'SFU calls are not configured on this server.',
        });
      }
    });

    socket.on('disconnect', (reason: string) => {
      rateLimiters.remove(socket.id);

      const user = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (user === undefined) {
        return;
      }

      const payload = { userId: user.userId, username: user.username };
      activityAt.delete(user.userId);
      presenceBroadcastAt.delete(user.userId);

      // A dropped socket ends every mesh call the user was in, whether the
      // disconnect was announced or not; peers must stop waiting for media.
      for (const groupId of groupCallRoster.removeEverywhere(user.userId)) {
        const group = groupStore.getGroup(groupId);
        if (group === undefined) continue;
        for (const member of group.members) {
          io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_LEFT, {
            groupId: String(groupId),
            from: user.userId,
            fromUsername: user.username,
          });
        }
      }

      if (reason === 'client namespace disconnect') {
        userRegistry.removeUserBySocketId(SocketId(socket.id));
        io.emit(EVENTS.SERVER.USER_LEFT, payload);
        logger.info({ userId: user.userId, reason }, 'user disconnected (explicit)');
      } else {
        userRegistry.markDisconnected(user.userId);
        io.emit(EVENTS.SERVER.USER_LEFT, payload);
        logger.warn({ userId: user.userId, reason }, 'user disconnected (unannounced)');
      }
    });
  });

  logger.info('server ready');
}
