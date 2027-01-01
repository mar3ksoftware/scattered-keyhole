import { createHash, randomBytes } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import type { Logger } from 'pino';
import type { Server as IoServer, Socket } from 'socket.io';

import type { AbuseReportStore } from './abuse-report-store';
import type { AccountStore } from './account-store';
import type { LivekitConfig } from './config';
import type { DeviceStore } from './devices';
import { checkCert, loginMessage, PairingBoard, verifyEcdsaSig } from './devices';
import type { DmSettingsStore } from './dm-settings-store';
import { GroupCallHandState } from './group-call-hand';
import { GroupCallRoster } from './group-call-roster';
import type { GroupInvite, GroupInviteStore } from './group-invite-store';
import type { GroupStore } from './group-store';
import type { KickVoteStore } from './kick-vote-store';
import type { MediaAuth } from './media-auth';
import type { MessageStore } from './message-store';
import type { OfflineMessageStore } from './offline-message-store';
import type { ProfileStore } from './profile-store';
import { PushNotifier, type PushProvider } from './push';
import { RateLimiterRegistry } from './rate-limiter';
import type { TombstoneStore } from './tombstone-store';
import type {
  ClientToServerEvents,
  GroupInfo,
  GroupInviteDto,
  GroupMember,
  GroupRole,
  GroupSelfDestructChangedPayload,
  KickTallyPayload,
  ServerToClientEvents,
  UserId,
  UserInfo,
} from './types';
import { CONSTANTS, EVENTS, GroupId, UserId as makeUserId, SocketId } from './types';
import type { UserDirectory } from './user-directory';
import type { UserRegistry } from './user-registry';
import {
  validateAuthLogoutPayload,
  validateCallAnswerPayload,
  validateCallChatPayload,
  validateCallEndPayload,
  validateCallHandPayload,
  validateCallIcePayload,
  validateCallOfferPayload,
  validateCallRejectPayload,
  validateDeviceLoginPayload,
  validateDevicePairAcceptPayload,
  validateDevicePairApprovePayload,
  validateDevicePairCreatePayload,
  validateDeviceRevokePayload,
  validateDisappearingSetPayload,
  validateE2eePublicKeyPayload,
  validateGroupAnnounceSetPayload,
  validateGroupCallAnswerPayload,
  validateGroupCallChatPayload,
  validateGroupCallHandPayload,
  validateGroupCallIcePayload,
  validateGroupCallJoinPayload,
  validateGroupCallKeyPayload,
  validateGroupCallLeavePayload,
  validateGroupCallOfferPayload,
  validateGroupCallSfuTokenPayload,
  validateGroupCreatePayload,
  validateGroupHistoryPayload,
  validateGroupInviteCreatePayload,
  validateGroupInviteListPayload,
  validateGroupInviteRevokePayload,
  validateGroupJoinDecidePayload,
  validateGroupJoinPayload,
  validateGroupJoinRequestsPayload,
  validateGroupKickResetPayload,
  validateGroupMemberDemotePayload,
  validateGroupMemberPromotePayload,
  validateGroupMemberRolePayload,
  validateGroupMessagePayload,
  validateGroupPersistentPayload,
  validateGroupSelfDestructPayload,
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
  validatePairingIdPayload,
  validatePollClosePayload,
  validatePollVotePayload,
  validateProfileUpdatePayload,
  validatePushRegisterPayload,
  validatePushSetPayload,
  validateReceiptReadPayload,
  validateRegisterPayload,
  validateReportSendPayload,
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

// Invite metadata on the wire — never echoes key material back.
const inviteDto = (invite: GroupInvite): GroupInviteDto => ({
  inviteId: invite.inviteId,
  createdAt: invite.createdAt,
  expiresAt: invite.expiresAt,
  maxUses: invite.maxUses,
  uses: invite.uses,
  revoked: invite.revoked,
  approval: invite.approval,
});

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
  groupInviteStore: GroupInviteStore,
  abuseReportStore: AbuseReportStore,
  logger: Logger,
  livekit: LivekitConfig = { livekitUrl: null, livekitApiKey: null, livekitApiSecret: null },
  // Item 14 (optional so pre-existing harnesses stay source-compatible):
  // device registry + push are absent only in tests that predate devices —
  // handlers then answer with an honest "not configured" error.
  deviceStore?: DeviceStore,
  pushProvider?: PushProvider,
): void {
  const pendingRegistrations = new Set<string>();

  // Item 14: per-socket device identity (set at auth / device:login) —
  // feeds push exclusion, same-device kick rules and revocation kicks.
  const socketSessions = new Map<string, { userId: UserId; deviceId: string }>();
  // Memory-only pairing board: a restart cancels pending pairs (10min TTL).
  const pairingBoard = new PairingBoard();

  const connectedDeviceIds = (userId: string): ReadonlySet<string> => {
    const ids = new Set<string>();
    for (const session of socketSessions.values()) {
      if (String(session.userId) === userId) ids.add(session.deviceId);
    }
    return ids;
  };

  // Built here (not in index.ts) because live-device exclusion depends on
  // this closure's socketSessions map.
  const pushNotifier: PushNotifier | undefined =
    deviceStore !== undefined && pushProvider !== undefined
      ? new PushNotifier({
          devices: deviceStore,
          prefs: notificationPrefsStore,
          provider: pushProvider,
          connectedDeviceIds,
          logger,
        })
      : undefined;

  // Item 14 kick rule: a re-login carrying a deviceId replaces only that
  // device's sessions (other linked devices stay); a legacy login without
  // one kicks everything (pre-device semantics, unchanged for old clients).
  const kickPreviousSessions = (
    previousSocketId: SocketId | undefined,
    currentSocketId: SocketId,
    deviceId: string | undefined,
  ): void => {
    const victims: string[] = [];
    if (previousSocketId !== undefined && previousSocketId !== currentSocketId) {
      const previousDevice = socketSessions.get(String(previousSocketId))?.deviceId;
      if (deviceId === undefined || (previousDevice !== undefined && previousDevice === deviceId)) {
        victims.push(String(previousSocketId));
      }
    }
    if (deviceId !== undefined) {
      for (const [sid, session] of socketSessions) {
        if (sid === String(currentSocketId)) continue;
        if (session.deviceId !== deviceId) continue;
        // Only this user's sockets — deviceId equality across accounts must
        // never kick a stranger.
        const current = userRegistry.getUserBySocketId(SocketId(currentSocketId));
        if (current !== undefined && String(session.userId) !== String(current.userId)) continue;
        victims.push(sid);
      }
    } else {
      // Legacy path: kick every other socket of this user.
      const current = userRegistry.getUserBySocketId(SocketId(currentSocketId));
      if (current !== undefined) {
        for (const sid of userRegistry.getSocketIdsForUser(current.userId)) {
          if (String(sid) !== String(currentSocketId)) victims.push(String(sid));
        }
        if (
          previousSocketId !== undefined &&
          previousSocketId !== currentSocketId &&
          !victims.includes(String(previousSocketId))
        ) {
          victims.push(String(previousSocketId));
        }
      } else if (previousSocketId !== undefined && previousSocketId !== currentSocketId) {
        victims.push(String(previousSocketId));
      }
    }
    for (const sid of new Set(victims)) {
      if (sid === String(currentSocketId)) continue;
      io.sockets.sockets.get(sid)?.disconnect(true);
    }
  };

  // Records the socket's device after auth: upserts the self row (or just
  // touches a linked row) and remembers the mapping for push/kick/revoke.
  const attachDeviceIdentity = (
    socket: TypedSocket,
    userInfo: { userId: UserId; username: string },
    deviceId: string | undefined,
    name: string | undefined,
  ): void => {
    if (deviceId === undefined) return;
    socketSessions.set(String(socket.id), { userId: userInfo.userId, deviceId });
    if (deviceStore === undefined) return;
    deviceStore.upsertSelf(String(userInfo.userId), userInfo.username, deviceId, name);
  };

  // Auth joins as a SIDE session when the account already has a live anchor
  // on a DIFFERENT device — linked devices coexist. Same-device re-login,
  // a dead/grace anchor and legacy clients (no deviceId) all take the
  // anchor path (replace + kick), exactly as before devices existed.
  const shouldAttachSide = (
    previous: UserInfo | undefined,
    incomingDeviceId: string | undefined,
  ): boolean => {
    if (previous === undefined || incomingDeviceId === undefined) return false;
    const anchorDevice = socketSessions.get(String(previous.socketId))?.deviceId;
    if (anchorDevice === incomingDeviceId) return false;
    const anchorSocket = io.sockets.sockets.get(String(previous.socketId));
    return anchorSocket?.connected === true;
  };

  // Item 12 dedicated limiters, layered on the global per-socket bucket:
  // invite creates, joins (keyed per IP — the invite-bruteforce gate), and
  // reports (5/hour).
  const inviteCreateLimiters = new RateLimiterRegistry(10, 60_000);
  const joinLimiters = new RateLimiterRegistry(10, 60_000);
  const reportLimiters = new RateLimiterRegistry(5, 3_600_000);
  // Pairing has its own per-IP budgets: `device:pair:status` polls on a
  // 1.2s×5 then 6.5s backoff (≈9/min steady state) and used to share the
  // 10/min join budget, so a second device behind the same NAT got limited
  // out of an otherwise valid pairing. Accept stays one-shot but no longer
  // competes with the poller either.
  const pairingAcceptLimiters = new RateLimiterRegistry(10, 60_000);
  const pairingPollLimiters = new RateLimiterRegistry(30, 60_000);
  // Per-boot salt for abuse-report hashes: rows are unlinkable across
  // restarts and useless outside this process.
  const abuseSalt = randomBytes(16).toString('base64url');

  // Ground truth for group message authorship (item 12.2): the relay sees
  // every id it delivers, so a plain member's delete of their own message
  // stays possible while a false declared-author claim cannot touch a
  // message the server remembers. Size-capped, oldest evicted first.
  const groupMessageAuthors = new Map<string, UserId>();
  const noteGroupMessageAuthor = (groupId: GroupId, targetId: string, author: UserId): void => {
    groupMessageAuthors.set(`${String(groupId)}|${targetId}`, author);
    if (groupMessageAuthors.size > 8000) {
      for (const key of groupMessageAuthors.keys()) {
        groupMessageAuthors.delete(key);
        if (groupMessageAuthors.size <= 4000) break;
      }
    }
  };

  // Item 15.2: the self-destruct purge consumer. The store owns the timer
  // and hands over what it has already removed: live groups (members hear
  // `group:deleted` and drop their local copy) and orphan rules whose
  // group died with a restart (persisted rows only, no one to notify).
  groupStore.setSelfDestructHandler(({ groups, orphanIds }) => {
    // Every persisted trace of the room goes; the offline queue is
    // DM-only (group ciphertext never enters it) and room media expires
    // on its own TTL — nothing else to wipe.
    const purgeRoom = (groupId: GroupId, name: string): void => {
      messageStore.purgeGroup(String(groupId));
      persistentMessageStore?.purgeGroup(String(groupId));
      starredStore?.purgeConversation(`group:${String(groupId)}`);
      notificationPrefsStore?.purgeConversation(`group:${String(groupId)}`);
      tombstoneStore.purgeGroup(String(groupId));
      groupInviteStore.purgeGroup(groupId);
      kickVoteStore.cancel(groupId);
      for (const key of [...groupMessageAuthors.keys()]) {
        if (key.startsWith(`${String(groupId)}|`)) groupMessageAuthors.delete(key);
      }
      logger.info({ groupId: String(groupId), name }, 'group self-destructed');
    };

    for (const group of groups) {
      try {
        purgeRoom(group.groupId, group.name);
        for (const member of group.members) {
          io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_DELETED, {
            groupId: String(group.groupId),
            reason: 'selfdestruct',
            timestamp: Date.now(),
          });
        }
      } catch (error) {
        logger.error({ err: error, groupId: String(group.groupId) }, 'self-destruct purge failed');
      }
    }

    // Orphan rules: the group row died with a restart but its rule and
    // persisted rows survived in SQLite — purge them the same way. No
    // fan-out is possible (no member list remains); clients already drop
    // the room from ACTIVE_GROUPS on reconnect.
    for (const groupId of orphanIds) {
      try {
        purgeRoom(groupId, '');
      } catch (error) {
        logger.error({ err: error, groupId: String(groupId) }, 'self-destruct orphan purge failed');
      }
    }
  });

  const memberRole = (group: GroupInfo, userId: UserId): GroupRole | undefined =>
    group.members.find((m) => m.userId === userId)?.role;
  const roleAtLeast = (role: GroupRole | undefined, min: GroupRole): boolean => {
    if (role === undefined) return false;
    const rank: Record<GroupRole, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };
    return rank[role] >= rank[min];
  };

  // Who is currently in a mesh call, per room. SFU rooms track membership on
  // the media server, so nothing is recorded for them here.
  const groupCallRoster = new GroupCallRoster();

  // Item 13: raised-hand state per room (mesh + SFU), also memory-only.
  const groupCallHands = new GroupCallHandState();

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
  // they must not be advertised as online while their sockets are gone. Item
  // 14: a user counts as online when ANY of their sockets (anchor or side)
  // is live — a linked device keeps the account online.
  const getConnectedUsers = (): readonly UserInfo[] =>
    userRegistry
      .getAllUsers()
      .filter((user) =>
        userRegistry
          .getSocketIdsForUser(user.userId)
          .some((socketId) => io.sockets.sockets.get(String(socketId))?.connected === true),
      )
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
    socket.emit(EVENTS.SERVER.MEDIA_TOKEN, { token: mediaAuth.issue(userId, String(socket.id)) });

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
      const sideAttach = shouldAttachSide(previous, valResult.data.deviceId);
      let userInfo: UserInfo | undefined;
      if (sideAttach && previous !== undefined) {
        userRegistry.addSideSocket(previous.userId, currentSocketId);
        userInfo = userRegistry.getUserBySocketId(currentSocketId);
      } else {
        userInfo = userRegistry.addUser(username, currentSocketId);
      }
      if (userInfo === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'username taken' });
        return;
      }
      userDirectory.rememberGuest(username);

      attachDeviceIdentity(socket, userInfo, valResult.data.deviceId, valResult.data.name);
      kickPreviousSessions(previous?.socketId, currentSocketId, valResult.data.deviceId);

      socket.join(String(userInfo.userId));
      if (!sideAttach) {
        io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
      }
      socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
      sendSnapshots(socket, userInfo.userId);
      flushOfflineMessages(socket, userInfo.username);
      emitPendingPairings();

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
        const sideAttach = shouldAttachSide(previous, valResult.data.deviceId);

        const result = await accountStore.createAccount(
          username,
          valResult.data.password,
          valResult.data.pin,
        );

        if (result.kind === 'register_error') {
          socket.emit(EVENTS.SERVER.REGISTER_ERROR, result);
          return;
        }

        let userInfo: UserInfo | undefined;
        if (sideAttach && previous !== undefined) {
          userRegistry.addSideSocket(result.userId, currentSocketId);
          userInfo = userRegistry.getUserBySocketId(currentSocketId);
        } else {
          userInfo = userRegistry.registerSocket(result.userId, result.username, currentSocketId);
        }
        if (userInfo === undefined) {
          socket.emit(EVENTS.SERVER.REGISTER_ERROR, {
            kind: 'register_error',
            reason: 'username_taken',
          });
          return;
        }

        attachDeviceIdentity(socket, userInfo, valResult.data.deviceId, valResult.data.name);
        kickPreviousSessions(previous?.socketId, currentSocketId, valResult.data.deviceId);

        socket.join(String(result.userId));
        if (!sideAttach) {
          io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
        }
        socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
        sendSnapshots(socket, result.userId);
        socket.emit(EVENTS.SERVER.REGISTER_SUCCESS, result);
        flushOfflineMessages(socket, result.username);
        emitPendingPairings();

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
        const sideAttach = shouldAttachSide(previous, valResult.data.deviceId);

        let userInfo: UserInfo | undefined;
        if (sideAttach && previous !== undefined) {
          userRegistry.addSideSocket(result.userId, currentSocketId);
          userInfo = userRegistry.getUserBySocketId(currentSocketId);
        } else {
          userInfo = userRegistry.registerSocket(result.userId, result.username, currentSocketId);
        }
        if (userInfo === undefined) {
          socket.emit(EVENTS.SERVER.LOGIN_ERROR, {
            kind: 'login_error',
            reason: 'invalid_credentials',
          });
          return;
        }

        attachDeviceIdentity(socket, userInfo, valResult.data.deviceId, valResult.data.name);
        kickPreviousSessions(previous?.socketId, currentSocketId, valResult.data.deviceId);

        socket.join(String(result.userId));
        if (!sideAttach) {
          io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
        }
        socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
        sendSnapshots(socket, result.userId);
        socket.emit(EVENTS.SERVER.LOGIN_SUCCESS, result);
        flushOfflineMessages(socket, result.username);
        emitPendingPairings();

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
          // Item 14: the recipient's OTHER (offline) devices get the
          // content-free "New message" push; connected ones just saw it.
          pushNotifier?.notifyDm(String(target.userId), sender.username);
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
      // Item 14: queued = recipient offline (or on a dead socket) → their
      // opted-in devices get the content-free push; the 500/30d queue will
      // deliver the ciphertext on next connect.
      pushNotifier?.notifyDm(String(queuedMessage.to), sender.username);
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
      // Item 14 decision 6: direct-target call signaling goes to the ANCHOR
      // socket only — a second device of the account must not ring/answer a
      // call it cannot join (documented v1 limitation).
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_OFFER, {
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
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_ANSWER, {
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
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_ICE, {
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
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_END, {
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
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_REJECT, {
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

    // Item 15.2: self-destruct rules — moderator-only, full-state fan-out
    // to every member (actor included). A past `destroyAt` is legal: the
    // sweeper purges the room on its next tick.
    socket.on(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: 'Rate limit exceeded' });
        return;
      }

      const valResult = validateGroupSelfDestructPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: valResult.errors.join(', ') });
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
      if (!groupStore.isMember(groupId, sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Not a group member' });
        return;
      }
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, {
          message: 'Only moderators can set self-destruct',
        });
        return;
      }

      const updated = groupStore.setSelfDestruct(groupId, {
        ...(valResult.data.destroyAt !== undefined ? { destroyAt: valResult.data.destroyAt } : {}),
        ...(valResult.data.idleDays !== undefined ? { idleDays: valResult.data.idleDays } : {}),
      });
      if (updated === undefined) return;

      const changed: GroupSelfDestructChangedPayload = {
        groupId: String(groupId),
        destroyAt: updated.destroyAt ?? null,
        idleDays: updated.idleDays ?? null,
        u: sender.username,
        timestamp: Date.now(),
      };
      // Full-state apply to every member including the actor: clients
      // replace both fields and skip optimistic updates.
      for (const member of updated.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED, changed);
      }
      logger.info(
        { groupId: String(groupId), destroyAt: changed.destroyAt, idleDays: changed.idleDays },
        'group self-destruct updated',
      );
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
      if (!roleAtLeast(senderMember?.role, 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can add members' });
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

      // Item 12.3: announce channel — only owner/admin may post.
      if (group.announceOnly) {
        const role = memberRole(group, sender.userId);
        if (role !== 'owner' && role !== 'admin') {
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: 'Only admins can post announcements',
          });
          return;
        }
      }

      const message = {
        groupId: valResult.data.groupId,
        from: sender.userId,
        fromUsername: sender.username,
        id: valResult.data.id,
        ciphertexts: valResult.data.ciphertexts,
        timestamp: Date.now(),
      };
      noteGroupMessageAuthor(groupId, message.id, sender.userId);
      // Item 15.2: every accepted group message resets the idle clock.
      groupStore.touchGroup(groupId);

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

      // Item 14: only PERSISTENT rooms push — their ciphertext is stored and
      // will be replayed, so the push points at something real. Ephemeral
      // rooms are fail-fast: an offline device would find nothing, so no
      // push is ever sent for them.
      if (group.persistent && pushNotifier !== undefined) {
        for (const member of group.members) {
          if (member.userId === sender.userId) continue;
          pushNotifier.notifyGroupMember(String(member.userId), String(groupId));
        }
      }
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

      // Item 12.2: group deletes are author-or-moderator+. The server cannot
      // know authorship of ephemeral ciphertext, so a non-moderator must
      // declare the author; when the relay remembers the message, that ground
      // truth overrides a false claim.
      if (resolved.conversation.kind === 'group') {
        const senderMember = resolved.conversation.members.find((m) => m.userId === sender.userId);
        if (!roleAtLeast(senderMember?.role, 'moderator')) {
          const deny = 'Only the author or a moderator can delete this message';
          if (valResult.data.from !== sender.username) {
            socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: deny });
            return;
          }
          const knownAuthor = groupMessageAuthors.get(
            `${String(resolved.conversation.groupId)}|${valResult.data.targetId}`,
          );
          if (knownAuthor !== undefined && knownAuthor !== sender.userId) {
            socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, { reason: deny });
            return;
          }
        }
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
          ...(valResult.data.option !== undefined ? { option: valResult.data.option } : {}),
          ...(valResult.data.options !== undefined ? { options: valResult.data.options } : {}),
          ...(valResult.data.order !== undefined ? { order: valResult.data.order } : {}),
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
        // Full-state snapshot (item 12.2): roles travel with members, so a
        // partial metadata apply alone would leave stale member lists.
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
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
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }
      io.to(String(target.userId)).emit(EVENTS.SERVER.NOTICE, {
        message: `You are no longer an admin of ${updated.name}`,
      });
      logger.info({ groupId, username }, 'group member demoted');
    });

    // ── Item 12.1/12.2: invites, joins, roles, announce, reports ──────

    socket.on(EVENTS.CLIENT.GROUP_INVITE_CREATE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const inviteResult = inviteCreateLimiters.check(socket.id);
      if (!inviteResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupInviteCreatePayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can manage invites' });
        return;
      }

      const invite = groupInviteStore.create({
        groupId,
        keyHash: valResult.data.keyHash,
        createdBy: sender.userId,
        expiresAt: Date.now() + valResult.data.expiresMs,
        maxUses: valResult.data.maxUses,
        approval: valResult.data.approval,
      });
      socket.emit(EVENTS.SERVER.GROUP_INVITE_CREATED, {
        inviteId: invite.inviteId,
        groupId: valResult.data.groupId,
        expiresAt: invite.expiresAt,
        maxUses: invite.maxUses,
        approval: invite.approval,
      });
      logger.info({ groupId }, 'group invite created');
    });

    socket.on(EVENTS.CLIENT.GROUP_INVITE_LIST, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupInviteListPayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can manage invites' });
        return;
      }

      groupInviteStore.prune();
      socket.emit(EVENTS.SERVER.GROUP_INVITE_LIST_RESULT, {
        groupId: valResult.data.groupId,
        invites: groupInviteStore.list(groupId).map(inviteDto),
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_INVITE_REVOKE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupInviteRevokePayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can manage invites' });
        return;
      }
      const invite = groupInviteStore.revoke(groupId, valResult.data.inviteId);
      if (invite === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Invite not found' });
        return;
      }

      const list = {
        groupId: valResult.data.groupId,
        invites: groupInviteStore.list(groupId).map(inviteDto),
      };
      for (const member of group.members) {
        if (roleAtLeast(member.role, 'moderator')) {
          io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_INVITE_LIST_RESULT, list);
        }
      }
      logger.info({ groupId }, 'group invite revoked');
    });

    socket.on(EVENTS.CLIENT.GROUP_JOIN, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'rate_limited' });
        return;
      }
      const valResult = validateGroupJoinPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'invalid_key' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      const groupId = GroupId(valResult.data.room);
      // Per-IP guess budget: only wrong keys consume it — the invite-
      // bruteforce gate. Valid, expired, revoked and exhausted outcomes mean
      // the caller already holds the capability, and successful joins are
      // bounded by maxUses anyway. The hard size cap keeps rotating
      // addresses from growing the map without bound.
      const consumeGuess = (): boolean => {
        if (joinLimiters.size > 20_000) joinLimiters.destroy();
        return joinLimiters.check(`ip:${String(socket.handshake.address ?? socket.id)}`).allowed;
      };
      const group = groupStore.getGroup(groupId);
      // An unknown room is indistinguishable from a wrong key: no oracle.
      if (group === undefined) {
        if (!consumeGuess()) {
          socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'rate_limited' });
          return;
        }
        socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'invalid_key' });
        return;
      }
      const lookup = groupInviteStore.findJoinable(groupId, valResult.data.keyHash);
      if (!lookup.ok) {
        if (lookup.reason === 'invalid_key' && !consumeGuess()) {
          socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'rate_limited' });
          return;
        }
        socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: lookup.reason });
        return;
      }
      const invite = lookup.invite;
      if (group.members.some((m) => m.userId === sender.userId)) {
        socket.emit(EVENTS.SERVER.GROUP_JOIN_RESULT, {
          groupId: valResult.data.room,
          status: 'member',
        });
        return;
      }
      if (group.members.length >= CONSTANTS.MAX_GROUP_MEMBERS) {
        socket.emit(EVENTS.SERVER.GROUP_JOIN_ERROR, { reason: 'full' });
        return;
      }

      if (invite.approval) {
        const request = groupInviteStore.addRequest({
          invite,
          userId: sender.userId,
          username: sender.username,
        });
        if (request !== undefined) {
          groupInviteStore.markUsed(invite);
          for (const member of group.members) {
            if (roleAtLeast(member.role, 'moderator')) {
              io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_JOIN_REQUESTED, {
                groupId: valResult.data.room,
                userId: String(sender.userId),
                username: sender.username,
                inviteId: invite.inviteId,
              });
            }
          }
        }
        socket.emit(EVENTS.SERVER.GROUP_JOIN_RESULT, {
          groupId: valResult.data.room,
          status: 'pending',
        });
        return;
      }

      if (!groupStore.addGroupMember(groupId, sender.userId, sender.username)) {
        socket.emit(EVENTS.SERVER.GROUP_JOIN_RESULT, {
          groupId: valResult.data.room,
          status: 'member',
        });
        return;
      }
      groupInviteStore.markUsed(invite);
      const updated = groupStore.getGroup(groupId);
      if (updated !== undefined) {
        for (const member of updated.members) {
          io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
        }
        const tally = kickVoteStore.getTally(groupId);
        if (tally !== undefined) {
          io.to(String(sender.userId)).emit(EVENTS.SERVER.GROUP_KICK_TALLY, tally);
        }
      }
      socket.emit(EVENTS.SERVER.GROUP_JOIN_RESULT, {
        groupId: valResult.data.room,
        status: 'member',
      });
      logger.info({ groupId }, 'group member joined via invite');
    });

    socket.on(EVENTS.CLIENT.GROUP_JOIN_REQUESTS, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupJoinRequestsPayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can manage join requests' });
        return;
      }

      groupInviteStore.prune();
      socket.emit(EVENTS.SERVER.GROUP_JOIN_REQUESTS_RESULT, {
        groupId: valResult.data.groupId,
        requests: groupInviteStore.requests(groupId).map((r) => ({
          userId: String(r.userId),
          username: r.username,
          inviteId: r.inviteId,
          requestedAt: r.requestedAt,
        })),
      });
    });

    socket.on(EVENTS.CLIENT.GROUP_JOIN_DECIDE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupJoinDecidePayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'moderator')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only moderators can manage join requests' });
        return;
      }

      const pending = groupInviteStore
        .requests(groupId)
        .find((r) => r.username === valResult.data.username);
      if (pending === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Join request not found' });
        return;
      }
      if (
        valResult.data.approve &&
        !groupStore.isMember(groupId, pending.userId) &&
        group.members.length >= CONSTANTS.MAX_GROUP_MEMBERS
      ) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Group is full' });
        return;
      }
      const request = groupInviteStore.decide(
        groupId,
        valResult.data.username,
        valResult.data.approve,
      );
      if (request === undefined) return;

      if (valResult.data.approve && !groupStore.isMember(groupId, request.userId)) {
        if (groupStore.addGroupMember(groupId, request.userId, request.username)) {
          const updated = groupStore.getGroup(groupId);
          if (updated !== undefined) {
            for (const member of updated.members) {
              io.to(String(member.userId)).emit(
                EVENTS.SERVER.GROUP_CREATED,
                withProfileGroup(updated),
              );
            }
            const tally = kickVoteStore.getTally(groupId);
            if (tally !== undefined) {
              io.to(String(request.userId)).emit(EVENTS.SERVER.GROUP_KICK_TALLY, tally);
            }
          }
        }
      }
      io.to(String(request.userId)).emit(EVENTS.SERVER.GROUP_JOIN_DECIDED, {
        groupId: valResult.data.groupId,
        approved: valResult.data.approve,
      });
      logger.info({ groupId, approved: valResult.data.approve }, 'join request decided');
    });

    socket.on(EVENTS.CLIENT.GROUP_MEMBER_ROLE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupMemberRolePayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'admin')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can change roles' });
        return;
      }
      const target = group.members.find((m) => m.username === valResult.data.username);
      if (target === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'User is not a group member' });
        return;
      }
      if (target.userId === group.createdBy) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'The owner role cannot be changed' });
        return;
      }

      const updated = groupStore.setMemberRole(
        groupId,
        valResult.data.username,
        valResult.data.role,
      );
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
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }
      const role = valResult.data.role;
      io.to(String(target.userId)).emit(EVENTS.SERVER.NOTICE, {
        message:
          role === 'moderator'
            ? `You are now a moderator of ${updated.name}`
            : role === 'admin'
              ? `You are now an admin of ${updated.name}`
              : `Your role in ${updated.name} was reset to member`,
      });
      logger.info({ groupId, role }, 'group member role set');
    });

    socket.on(EVENTS.CLIENT.GROUP_ANNOUNCE_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupAnnounceSetPayload(payload);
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
      if (!roleAtLeast(memberRole(group, sender.userId), 'admin')) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Only admins can change group settings' });
        return;
      }

      const updated = groupStore.updateGroup(groupId, { announceOnly: valResult.data.enabled });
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
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CREATED, withProfileGroup(updated));
      }
      logger.info({ groupId, enabled: valResult.data.enabled }, 'group announce mode set');
    });

    socket.on(EVENTS.CLIENT.REPORT_SEND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const reportResult = reportLimiters.check(socket.id);
      if (!reportResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateReportSendPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;

      // Hashed abuse mailbox (item 12.4): the row carries a salted digest
      // only — no reporter, no target, no reason text in the clear, and the
      // log line stays free of payload fields. Fields are '|'-separated;
      // usernames, UUIDs and enums can never contain that separator.
      const reportHash = createHash('sha256')
        .update(abuseSalt)
        .update('|')
        .update(String(sender.userId))
        .update('|')
        .update(valResult.data.kind)
        .update('|')
        .update(valResult.data.target)
        .update('|')
        .update(valResult.data.targetId ?? '')
        .update('|')
        .update(valResult.data.reason ?? '')
        .digest('base64url');
      abuseReportStore.report(reportHash);
      socket.emit(EVENTS.SERVER.REPORT_ACKED, { ok: true });
      logger.info('abuse report filed');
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
        if (!roleAtLeast(senderMember?.role, 'moderator')) {
          socket.emit(EVENTS.SERVER.MESSAGE_REJECTED, {
            reason: "Only moderators can delete others' messages",
          });
          return;
        }
      }
      // DM (item 15.1): EITHER participant may redact. Authorship of
      // ephemeral ciphertext is unknowable to the relay (the burn flag lives
      // inside it), message:delete has always accepted both sides, and
      // burn-on-read requires the recipient to trigger the sync delete.
      // The old branch compared the resolved peer against the sender —
      // always unequal, since `to` resolves to the OTHER participant — so it
      // rejected every DM redact, including the author's own.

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

    // ── Item 14: devices, pairing, push ───────────────────────────────
    // Every socket handler is rate-limited (10/s); the pre-login pairing
    // and device:login flows are additionally IP-limited like invite joins.
    // No pairing code, token, cert or key blob is ever logged.

    const deviceNotConfigured = (): void => {
      socket.emit(EVENTS.SERVER.ERROR, {
        message: 'Device support is not configured on this server',
      });
    };

    // Replay pairing requests awaiting this account's approval — covers a
    // reconnect between accept and approve.
    const emitPendingPairings = (): void => {
      if (deviceStore === undefined) return;
      const holder = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (holder === undefined) return;
      for (const session of pairingBoard.pendingForApprover(String(holder.userId))) {
        if (session.pending === undefined) continue;
        socket.emit(EVENTS.SERVER.DEVICE_PAIR_REQUEST, {
          pairingId: session.pairingId,
          name: session.pending.name,
          encPub: session.pending.encPub,
          sigPub: session.pending.sigPub,
        });
      }
    };

    socket.on(EVENTS.CLIENT.DEVICE_LIST, () => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const connected = connectedDeviceIds(String(sender.userId));
      socket.emit(EVENTS.SERVER.DEVICE_LIST_RESULT, {
        devices: deviceStore
          .list(String(sender.userId))
          .map((row) => deviceStore.toDto(row, connected.has(row.deviceId))),
      });
    });

    socket.on(EVENTS.CLIENT.DEVICE_REVOKE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateDeviceRevokePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const row = deviceStore.revoke(String(sender.userId), valResult.data.deviceId);
      if (row === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Device not found' });
        return;
      }
      // Kick live sessions of the revoked device (the actor's own socket is
      // exempt — revoking yourself ends future logins, not this session).
      for (const [sid, session] of socketSessions) {
        if (sid === String(socket.id)) continue;
        if (String(session.userId) !== String(sender.userId)) continue;
        if (session.deviceId !== valResult.data.deviceId) continue;
        const target = io.sockets.sockets.get(sid);
        target?.emit(EVENTS.SERVER.DEVICE_REVOKED, { deviceId: valResult.data.deviceId });
        target?.disconnect(true);
      }
      logger.info({ userId: sender.userId, deviceId: valResult.data.deviceId }, 'device revoked');
      const connected = connectedDeviceIds(String(sender.userId));
      socket.emit(EVENTS.SERVER.DEVICE_LIST_RESULT, {
        devices: deviceStore
          .list(String(sender.userId))
          .map((r) => deviceStore.toDto(r, connected.has(r.deviceId))),
      });
    });

    socket.on(EVENTS.CLIENT.DEVICE_PAIR_CREATE, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateDevicePairCreatePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const own = socketSessions.get(String(socket.id));
      if (own === undefined || deviceStore === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'This device is not identified' });
        return;
      }
      const session = pairingBoard.create({
        userId: sender.userId,
        username: sender.username,
        approverDeviceId: own.deviceId,
        signPub: valResult.data.signPub,
      });
      socket.emit(EVENTS.SERVER.DEVICE_PAIR_CREATED, {
        pairingId: session.pairingId,
        code: session.code,
        expiresAt: session.createdAt + CONSTANTS.PAIRING_TTL_MS,
      });
      logger.info({ userId: sender.userId }, 'device pairing created');
    });

    socket.on(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, (payload) => {
      const ipKey = `ip:${String(socket.handshake.address ?? socket.id)}`;
      if (pairingAcceptLimiters.size > 20_000) pairingAcceptLimiters.destroy();
      if (!pairingAcceptLimiters.check(ipKey).allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateDevicePairAcceptPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const session = pairingBoard.acceptByCode(valResult.data.code, {
        name: valResult.data.name,
        encPub: valResult.data.encPub,
        sigPub: valResult.data.sigPub,
      });
      if (session === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Invalid or expired pairing code' });
        return;
      }
      // Tell every live socket of the approver's account.
      for (const sid of userRegistry.getSocketIdsForUser(session.userId)) {
        io.sockets.sockets.get(String(sid))?.emit(EVENTS.SERVER.DEVICE_PAIR_REQUEST, {
          pairingId: session.pairingId,
          name: valResult.data.name,
          encPub: valResult.data.encPub,
          sigPub: valResult.data.sigPub,
        });
      }
      socket.emit(EVENTS.SERVER.DEVICE_PAIR_ACCEPTED, { pairingId: session.pairingId });
    });

    socket.on(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, async (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateDevicePairApprovePayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const session = pairingBoard.get(valResult.data.pairingId);
      if (session === undefined || String(session.userId) !== String(sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Pairing session not found or expired' });
        return;
      }
      if (session.state !== 'accepted' || session.pending === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Pairing is not awaiting approval' });
        return;
      }
      // The creating device signs the exact cert string; only its key can
      // produce a valid approval (any account socket may carry the bytes).
      const sigOk = await verifyEcdsaSig(session.signPub, valResult.data.cert, valResult.data.sig);
      if (!sigOk) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Invalid approval signature' });
        return;
      }
      const pending = session.pending;
      const check = checkCert(valResult.data.cert, {
        userId: String(session.userId),
        deviceId: pending.deviceId,
        encPub: pending.encPub,
        sigPub: pending.sigPub,
      });
      if (!check.ok) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Invalid certificate' });
        return;
      }
      // Device-cap pre-flight BEFORE concluding the session: with the
      // session-first order below, an insertLinked('limit') failure would
      // leave the secondary with approved keys but no row (bogus
      // unknown_device on login). Mirrors insertLinked's own rule (an
      // existing row for the same deviceId may still upsert) and runs
      // synchronously into the insert, so the limit cannot be hit after
      // markApproved.
      const existingRow = deviceStore.get(String(session.userId), pending.deviceId);
      if (
        existingRow === undefined &&
        deviceStore.countActiveLinked(String(session.userId)) >= CONSTANTS.MAX_LINKED_DEVICES
      ) {
        socket.emit(EVENTS.SERVER.ERROR, {
          message: `Device limit reached (${CONSTANTS.MAX_LINKED_DEVICES} linked devices)`,
        });
        return;
      }
      // Conclude the in-memory session FIRST: a concurrent deny/TTL during
      // the signature await must not leave an orphan linked row that no
      // device ever received keys for. If the row write then fails, the
      // secondary's login fails cleanly with unknown_device.
      const approved = pairingBoard.markApproved(valResult.data.pairingId, {
        cert: valResult.data.cert,
        keyBlob: {
          ciphertext: valResult.data.ciphertext,
          iv: valResult.data.iv,
        },
        deviceId: pending.deviceId,
      });
      if (approved === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Pairing is not awaiting approval' });
        return;
      }
      const inserted = deviceStore.insertLinked({
        userId: String(session.userId),
        username: session.username,
        deviceId: pending.deviceId,
        name: pending.name,
        encPub: pending.encPub,
        sigPub: pending.sigPub,
        cert: valResult.data.cert,
        certSig: valResult.data.sig,
        expiresAt: check.fields.exp,
      });
      if (inserted === 'limit') {
        socket.emit(EVENTS.SERVER.ERROR, {
          message: `Device limit reached (${CONSTANTS.MAX_LINKED_DEVICES} linked devices)`,
        });
        return;
      }
      for (const sid of userRegistry.getSocketIdsForUser(session.userId)) {
        io.sockets.sockets.get(String(sid))?.emit(EVENTS.SERVER.DEVICE_PAIR_APPROVED, {
          pairingId: session.pairingId,
        });
      }
      logger.info({ userId: session.userId, deviceId: pending.deviceId }, 'linked device approved');
    });

    socket.on(EVENTS.CLIENT.DEVICE_PAIR_DENY, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validatePairingIdPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const session = pairingBoard.get(valResult.data.pairingId);
      if (session === undefined || String(session.userId) !== String(sender.userId)) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Pairing session not found or expired' });
        return;
      }
      if (pairingBoard.markDenied(valResult.data.pairingId) === undefined) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Pairing already concluded' });
        return;
      }
      for (const sid of userRegistry.getSocketIdsForUser(session.userId)) {
        io.sockets.sockets.get(String(sid))?.emit(EVENTS.SERVER.DEVICE_PAIR_DENIED, {
          pairingId: session.pairingId,
        });
      }
    });

    socket.on(EVENTS.CLIENT.DEVICE_PAIR_STATUS, (payload) => {
      const ipKey = `ip:${String(socket.handshake.address ?? socket.id)}`;
      if (pairingPollLimiters.size > 20_000) pairingPollLimiters.destroy();
      if (!pairingPollLimiters.check(ipKey).allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validatePairingIdPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.ERROR, { message: valResult.errors.join(', ') });
        return;
      }
      const session = pairingBoard.get(valResult.data.pairingId);
      if (session === undefined) {
        // Unknown or aged-out session reads as expired to the poller.
        socket.emit(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, { state: 'expired' });
        return;
      }
      if (session.state === 'approved' && session.approved !== undefined) {
        socket.emit(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, {
          state: 'approved',
          username: session.username,
          deviceId: session.approved.deviceId,
          cert: session.approved.cert,
          keyBlob: session.approved.keyBlob,
        });
        return;
      }
      if (session.state === 'denied') {
        socket.emit(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, { state: 'denied' });
        return;
      }
      // awaiting/accepted: nothing sensitive yet — no username, no keys.
      socket.emit(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, { state: 'pending' });
    });

    socket.on(EVENTS.CLIENT.DEVICE_LOGIN, async (payload) => {
      const ipKey = `ip:${String(socket.handshake.address ?? socket.id)}`;
      if (!joinLimiters.check(ipKey).allowed) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'rate_limited' });
        return;
      }
      const valResult = validateDeviceLoginPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'validation_failed' });
        return;
      }
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const row = deviceStore.getByDeviceIdForLogin(valResult.data.deviceId);
      if (row === undefined) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'unknown_device' });
        return;
      }
      if (row.revoked) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'revoked' });
        return;
      }
      if (row.expiresAt !== null && Date.now() >= row.expiresAt) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'expired' });
        return;
      }
      if (Math.abs(Date.now() - valResult.data.ts) > CONSTANTS.DEVICE_LOGIN_SKEW_MS) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'stale_timestamp' });
        return;
      }
      if (row.sigPub === null) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'unknown_device' });
        return;
      }
      const sigOk = await verifyEcdsaSig(
        row.sigPub,
        loginMessage(valResult.data.deviceId, valResult.data.ts),
        valResult.data.sig,
      );
      if (!sigOk) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'bad_signature' });
        return;
      }

      const currentSocketId = SocketId(socket.id);
      const previous = userRegistry.getUserByUsername(row.username);
      const sideAttach = shouldAttachSide(previous, valResult.data.deviceId);
      let userInfo: UserInfo | undefined;
      if (sideAttach && previous !== undefined) {
        userRegistry.addSideSocket(previous.userId, currentSocketId);
        userInfo = userRegistry.getUserBySocketId(currentSocketId);
      } else {
        userInfo = userRegistry.registerSocket(
          makeUserId(row.userId),
          row.username,
          currentSocketId,
        );
      }
      if (userInfo === undefined) {
        socket.emit(EVENTS.SERVER.DEVICE_LOGIN_ERROR, { reason: 'validation_failed' });
        return;
      }

      socketSessions.set(String(socket.id), { userId: userInfo.userId, deviceId: row.deviceId });
      deviceStore.touch(row.userId, row.deviceId);
      kickPreviousSessions(previous?.socketId, currentSocketId, valResult.data.deviceId);

      socket.join(String(userInfo.userId));
      if (!sideAttach) {
        io.emit(EVENTS.SERVER.USER_JOINED, withProfile(userInfo));
      }
      socket.emit(EVENTS.SERVER.ACTIVE_USERS, getConnectedUsers());
      sendSnapshots(socket, userInfo.userId);
      socket.emit(EVENTS.SERVER.DEVICE_LOGIN_SUCCESS, {
        userId: userInfo.userId,
        username: userInfo.username,
        deviceId: row.deviceId,
      });
      flushOfflineMessages(socket, userInfo.username);
      emitPendingPairings();
      logger.info({ userId: userInfo.userId, deviceId: row.deviceId }, 'linked device logged in');
    });

    socket.on(EVENTS.CLIENT.PUSH_REGISTER, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'rate_limited' });
        return;
      }
      const valResult = validatePushRegisterPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'validation_failed' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      const own = socketSessions.get(String(socket.id));
      if (sender === undefined || own === undefined) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'device_required' });
        return;
      }
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const ok = deviceStore.registerPushToken(
        String(sender.userId),
        own.deviceId,
        valResult.data.token,
        valResult.data.platform,
      );
      socket.emit(EVENTS.SERVER.PUSH_RESULT, ok ? { ok: true } : { ok: false, error: 'no_device' });
    });

    socket.on(EVENTS.CLIENT.PUSH_SET, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'rate_limited' });
        return;
      }
      const valResult = validatePushSetPayload(payload);
      if (!valResult.success) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'validation_failed' });
        return;
      }
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      const own = socketSessions.get(String(socket.id));
      if (sender === undefined || own === undefined) {
        socket.emit(EVENTS.SERVER.PUSH_RESULT, { ok: false, error: 'device_required' });
        return;
      }
      if (deviceStore === undefined) {
        deviceNotConfigured();
        return;
      }
      const ok = deviceStore.setPushEnabled(
        String(sender.userId),
        own.deviceId,
        valResult.data.enabled,
      );
      socket.emit(EVENTS.SERVER.PUSH_RESULT, ok ? { ok: true } : { ok: false, error: 'no_device' });
    });

    // `auth:logout`: the client is about to disconnect on purpose — drop the
    // media token issued to THIS socket so uploads stop immediately instead
    // of lingering for the full TTL. Other devices keep their own tokens.
    socket.on(EVENTS.CLIENT.AUTH_LOGOUT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) return;
      const valResult = validateAuthLogoutPayload(payload);
      if (!valResult.success) return;
      mediaAuth.revoke(String(socket.id));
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
          hands: groupCallHands.hands(groupId),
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
        hands: groupCallHands.hands(groupId),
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
      groupCallHands.remove(groupId, sender.userId);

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

      io.to(String(target.socketId)).emit(EVENTS.SERVER.GROUP_CALL_OFFER, {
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

      io.to(String(target.socketId)).emit(EVENTS.SERVER.GROUP_CALL_ANSWER, {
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

      io.to(String(target.socketId)).emit(EVENTS.SERVER.GROUP_CALL_ICE, {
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
        // Item 13: SFU joiners never receive a roster, so hand state ships
        // as its own snapshot right after the credentials.
        socket.emit(EVENTS.SERVER.GROUP_CALL_HAND_STATE, {
          groupId: String(groupId),
          hands: groupCallHands.hands(groupId),
        });
        logger.info({ groupId }, 'sfu token issued');
      } catch (err) {
        logger.error({ groupId, err }, 'sfu token mint failed');
        socket.emit(EVENTS.SERVER.ERROR, {
          message: 'SFU calls are not configured on this server.',
        });
      }
    });

    // ── Item 13: in-call chat — pure relay, never stored or queued ──
    socket.on(EVENTS.CLIENT.CALL_CHAT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateCallChatPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      const relay = {
        from: sender.userId,
        fromUsername: sender.username,
        ciphertext: valResult.data.ciphertext,
        iv: valResult.data.iv,
        at: Date.now(),
      };
      // Echo to the sender so both sides render from the same event; an
      // offline target simply has no socket in the room and never receives
      // it — nothing is persisted anywhere.
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_CHAT, relay);
      socket.emit(EVENTS.SERVER.CALL_CHAT, relay);
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_CHAT, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupCallChatPayload(payload);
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
      const relay = {
        groupId: String(groupId),
        from: sender.userId,
        fromUsername: sender.username,
        ciphertexts: valResult.data.ciphertexts,
        at: Date.now(),
      };
      for (const member of group.members) {
        if (member.userId === sender.userId) continue;
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_CHAT, relay);
      }
      socket.emit(EVENTS.SERVER.GROUP_CALL_CHAT, relay);
    });

    // ── Item 13: raise-hand — ephemeral boolean state, topology-agnostic ──
    socket.on(EVENTS.CLIENT.CALL_HAND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateCallHandPayload(payload);
      if (!valResult.success) return;
      const sender = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (sender === undefined) return;
      const target = userRegistry.getUserByUsername(valResult.data.to);
      if (target === undefined) return;
      const relay = {
        from: sender.userId,
        fromUsername: sender.username,
        raised: valResult.data.raised,
      };
      io.to(String(target.socketId)).emit(EVENTS.SERVER.CALL_HAND, relay);
      socket.emit(EVENTS.SERVER.CALL_HAND, relay);
    });

    socket.on(EVENTS.CLIENT.GROUP_CALL_HAND, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupCallHandPayload(payload);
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
      // Repeat toggles that don't change state skip the fan-out; joiners
      // still learn the current set from roster / hand_state snapshots.
      if (!groupCallHands.set(groupId, sender.userId, valResult.data.raised)) return;
      for (const member of group.members) {
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_HAND, {
          groupId: String(groupId),
          from: sender.userId,
          fromUsername: sender.username,
          raised: valResult.data.raised,
        });
      }
      logger.debug({ groupId, userId: sender.userId }, 'group call hand toggled');
    });

    // ── Item 13: transient SFU media-key distribution — relay-only ──
    socket.on(EVENTS.CLIENT.GROUP_CALL_KEY, (payload) => {
      const rlResult = rateLimiters.check(socket.id);
      if (!rlResult.allowed) {
        socket.emit(EVENTS.SERVER.ERROR, { message: 'Rate limit exceeded' });
        return;
      }
      const valResult = validateGroupCallKeyPayload(payload);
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
      const relay = {
        groupId: String(groupId),
        from: sender.userId,
        fromUsername: sender.username,
        ciphertexts: valResult.data.ciphertexts,
        at: Date.now(),
      };
      for (const member of group.members) {
        if (member.userId === sender.userId) continue;
        io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_KEY, relay);
      }
      // The sender's own client derives/keeps its copy locally; no echo.
    });

    socket.on('disconnect', (reason: string) => {
      rateLimiters.remove(socket.id);
      inviteCreateLimiters.remove(socket.id);
      reportLimiters.remove(socket.id);

      // Always drop the device session first — a socket kicked by a
      // same-device re-login may already be unmapped from the registry.
      socketSessions.delete(String(socket.id));

      const user = userRegistry.getUserBySocketId(SocketId(socket.id));
      if (user === undefined) {
        return;
      }

      // Item 14: detach this socket first — an anchor with live side sockets
      // promotes one of them, so the account can stay online on other devices.
      userRegistry.detachSocket(SocketId(socket.id));
      const stillOnline = userRegistry
        .getSocketIdsForUser(user.userId)
        .some((sid) => io.sockets.sockets.get(String(sid))?.connected === true);

      if (stillOnline) {
        // Another device of this account is still connected: presence, call
        // state and grace timers all stay untouched — this was just one
        // session going away.
        logger.info({ userId: user.userId, reason }, 'device session closed');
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

      // Item 13: a dropped socket also lowers any raised hand. Mesh rooms
      // already heard GROUP_CALL_LEFT above; the explicit false fan-out
      // keeps SFU rooms (absent from the roster) from showing a stale badge.
      for (const groupId of groupCallHands.removeEverywhere(user.userId)) {
        const group = groupStore.getGroup(groupId);
        if (group === undefined) continue;
        for (const member of group.members) {
          io.to(String(member.userId)).emit(EVENTS.SERVER.GROUP_CALL_HAND, {
            groupId: String(groupId),
            from: user.userId,
            fromUsername: user.username,
            raised: false,
          });
        }
      }

      if (reason === 'client namespace disconnect') {
        userRegistry.removeUser(user.userId);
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
