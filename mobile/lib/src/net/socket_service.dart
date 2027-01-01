// ── Socket service ────────────────────────────────────────────────────────
//
// Thin, contract-typed wrapper around `socket_io_client`. Owns the single
// Socket.IO connection used by the chat controller and exposes one typed
// helper per event from `backend/src/types.ts`:
//
//   * every `EVENTS.CLIENT` event gets a `send*` method,
//   * every `EVENTS.SERVER` event gets an `on*` registration method that
//     parses the wire payload into the corresponding model,
//   * connection lifecycle events (`connect`, `disconnect`, `connect_error`,
//     `reconnect_attempt`) get their own `on*` methods.
//
// The interface is injectable: tests substitute a fake implementation instead
// of opening a real connection.

import 'package:socket_io_client/socket_io_client.dart' as sio;

import '../models/models.dart';
import 'chat_events.dart';

/// Removes a listener previously registered through a `SocketService.on*`
/// method.
typedef Unsubscribe = void Function();

/// Contract-typed view of the Socket.IO connection.
abstract interface class SocketService {
  /// Default backend URL for desktop tests and local development.
  ///
  /// The Android emulator reaches the host machine via
  /// `http://10.0.2.2:3000` instead.
  static const String defaultUrl = 'http://localhost:3000';

  // ── Connection lifecycle ───────────────────────────────────────────────

  /// Whether the underlying transport is currently connected.
  bool get isConnected;

  /// Opens the connection (no-op when already connected).
  void connect();

  /// Closes the connection.
  void disconnect();

  // ── Outbound: client -> server ─────────────────────────────────────────

  /// `user:join` — join as a guest.
  void sendUserJoin(UserJoinPayload payload);

  /// `message:send` — send an encrypted private message.
  void sendMessageSend(EncryptedMessagePayload payload);

  /// `e2ee:public_key` — share our public key with [E2eePublicKeyPayload.to].
  void sendE2eePublicKey(E2eePublicKeyPayload payload);

  /// `e2ee:mlkem_ct` — send a protocol-v1 ML-KEM ciphertext to
  /// [E2eeMlkemCtPayload.to].
  void sendE2eeMlkemCt(E2eeMlkemCtPayload payload);

  /// `user:register` — create an account.
  void sendRegister(RegisterPayload payload);

  /// `user:login` — authenticate an existing account.
  void sendLogin(LoginPayload payload);

  /// `group:create` — create a group chat.
  void sendGroupCreate(GroupCreatePayload payload);

  /// `group:message:send` — send an encrypted group message.
  void sendGroupMessage(GroupEncryptedPayload payload);

  /// `group:member:add` — add a member to a group (admin only).
  void sendGroupMemberAdd(GroupTargetPayload payload);

  /// `group:member:remove` — remove a member from a group (admin only).
  void sendGroupMemberRemove(GroupTargetPayload payload);

  /// `group:kick:vote` — cast a vote to kick a member.
  void sendGroupKickVote(GroupTargetPayload payload);

  /// `typing:send` — (de)activate our typing indicator in a conversation.
  void sendTypingSend(TypingSendPayload payload);

  /// `receipt:read` — mark a DM read up to a message timestamp.
  void sendReceiptRead(ReceiptReadPayload payload);

  /// `message:react` — toggle an emoji reaction on a message.
  void sendReact(MessageReactPayload payload);

  /// `message:edit` — replace an author-owned message body.
  void sendEdit(MessageEditPayload payload);

  /// `message:delete` — tombstone an author-owned message.
  void sendDelete(MessageDeletePayload payload);

  /// `profile:update` — publish our display name and status.
  void sendProfileUpdate(ProfileUpdatePayload payload);

  /// `poll:vote` — cast (or change) our vote on a poll.
  void sendPollVote(PollVotePayload payload);

  /// `poll:close` — close a poll we authored.
  void sendPollClose(PollClosePayload payload);

  /// `group:update` — rename a group and/or set its description (admin only).
  void sendGroupUpdate(GroupUpdatePayload payload);

  /// `group:selfdestruct:set` — moderator-only self-destruct rules
  /// (Item 15.2); both rule fields travel together.
  void sendGroupSelfDestructSet(GroupSelfDestructSetPayload payload);

  /// `message:pin` — pin or unpin a message in the conversation's slot.
  void sendPin(MessagePinPayload payload);

  /// `disappearing:set` — set a conversation's disappearing-message timer.
  void sendDisappearingSet(DisappearingSetPayload payload);
  void sendGroupMemberPromote(GroupTargetPayload payload);
  void sendGroupMemberDemote(GroupTargetPayload payload);
  void sendRedact(MessageDeletePayload payload);
  void sendKickReset(GroupTargetPayload payload);

  // ── Item 12: invites, joins, roles, announce, reports ──
  void sendGroupMemberRole(GroupRoleSetPayload payload);
  void sendGroupAnnounceSet(GroupAnnounceSetPayload payload);
  void sendGroupInviteCreate(GroupInviteCreatePayload payload);
  void sendGroupInviteList(GroupInviteListPayload payload);
  void sendGroupInviteRevoke(GroupInviteRevokePayload payload);
  void sendGroupJoin(GroupJoinPayload payload);
  void sendGroupJoinRequests(GroupJoinRequestsPayload payload);
  void sendGroupJoinDecide(GroupJoinDecidePayload payload);
  void sendReport(ReportSendPayload payload);

  // ── Item 14: devices, pairing, linked login, push ──

  /// `device:list` — request our own device rows.
  void sendDeviceList();

  /// `device:revoke` — revoke one device row (kicks its live socket).
  void sendDeviceRevoke(DeviceRevokePayload payload);

  /// `device:pair:create` — open a pairing session as the approver.
  void sendDevicePairCreate(DevicePairCreatePayload payload);

  /// `device:pair:accept` — join a pairing as the secondary (pre-login).
  void sendDevicePairAccept(DevicePairAcceptPayload payload);

  /// `device:pair:approve` — sign the cert and hand over the key blob.
  void sendDevicePairApprove(DevicePairApprovePayload payload);

  /// `device:pair:deny` — refuse (or cancel) a pairing session.
  void sendDevicePairDeny(PairingIdPayload payload);

  /// `device:pair:status` — poll a pairing as the secondary (pre-login).
  void sendDevicePairStatus(PairingIdPayload payload);

  /// `device:login` — authenticate as a linked device (pre-login).
  void sendDeviceLogin(DeviceLoginPayload payload);

  /// `push:register` — store this device's FCM token (identified socket).
  void sendPushRegister(PushRegisterPayload payload);

  /// `push:set` — per-device push opt-in toggle.
  void sendPushSet(PushSetPayload payload);

  /// `auth:logout` — revoke this socket's media token before disconnecting.
  void sendAuthLogout();

  /// `call:offer` — start a 1:1 call with [CallOfferPayload.to].
  void sendCallOffer(CallOfferPayload payload);

  /// `call:answer` — accept a call and hand back our SDP answer.
  void sendCallAnswer(CallAnswerPayload payload);

  /// `call:ice` — relay one ICE candidate to the call peer.
  void sendCallIce(CallIcePayload payload);

  /// `call:end` — hang up an active call.
  void sendCallEnd(CallEndPayload payload);

  /// `call:reject` — decline an incoming call.
  void sendCallReject(CallEndPayload payload);

  /// `group:topology` — admin-only switch of a room's call topology.
  void sendGroupTopology(GroupTopologyPayload payload);

  /// `notif:prefs:set` — update notification preferences.
  void sendNotifPrefsSet(NotifPrefsSetPayload payload);

  /// Inbound `notif:prefs:result`.
  Unsubscribe onNotifPrefsResult(void Function(NotifPrefsResultPayload payload) handler);

  /// `message:star` — star/unstar a message.
  void sendStarMessage(MessageStarPayload payload);

  /// `starred:list` — request the user's starred message ids.
  void sendStarredList();

  /// Inbound `starred:result`.
  Unsubscribe onStarredResult(void Function(StarredResultPayload payload) handler);

  /// `group:persistent:set` — admin-only persistence toggle.
  void sendGroupPersistentSet(GroupPersistentPayload payload);

  /// `group:history` — request stored messages for a persistent room.
  void sendGroupHistory(GroupHistoryPayload payload);

  /// Inbound `group:history:result`.
  Unsubscribe onGroupHistoryResult(
    void Function(GroupHistoryResultPayload payload) handler,
  );

  /// `group_call:join` — enter a mesh group call.
  void sendGroupCallJoin(GroupCallJoinPayload payload);

  /// `group_call:leave` — leave the current mesh group call.
  void sendGroupCallLeave(GroupCallLeavePayload payload);

  /// `group_call:offer` — offer to one mesh call peer.
  void sendGroupCallOffer(GroupCallOfferPayload payload);

  /// `group_call:answer` — answer one mesh call peer's offer.
  void sendGroupCallAnswer(GroupCallAnswerPayload payload);

  /// `group_call:ice` — relay one ICE candidate to a mesh call peer.
  void sendGroupCallIce(GroupCallIcePayload payload);

  /// `group_call:sfu_token` — ask for LiveKit credentials for an SFU room.
  void sendGroupCallSfuToken(GroupCallSfuTokenPayload payload);

  /// `call:chat` — one pairwise ciphertext for the call peer (Item 13).
  void sendCallChat(CallChatPayload payload);

  /// `group_call:chat` — per-member fan-out of one in-call message.
  void sendGroupCallChat(GroupCallChatPayload payload);

  /// `call:hand` — raise/lower our hand in a 1:1 call (pure relay).
  void sendCallHand(CallHandPayload payload);

  /// `group_call:hand` — raise/lower our hand in a group call.
  void sendGroupCallHand(GroupCallHandPayload payload);

  /// `group_call:key` — transient SFU key fan-out (relay-only, never
  /// stored).
  void sendGroupCallKey(GroupCallKeyPayload payload);

  // ── Inbound: server -> client ──────────────────────────────────────────

  /// `user:joined` — a user (possibly us) joined; broadcast to everyone.
  Unsubscribe onUserJoined(void Function(UserInfo user) handler);

  /// `user:left` — a user disconnected; broadcast to everyone.
  Unsubscribe onUserLeft(void Function(UserLeftPayload payload) handler);

  /// `active_users` — roster snapshot sent to a freshly joined socket.
  Unsubscribe onActiveUsers(void Function(List<UserInfo> users) handler);

  /// `active_groups` — group snapshot sent to a freshly joined socket.
  Unsubscribe onActiveGroups(void Function(List<GroupInfo> groups) handler);

  /// `private_message` — an encrypted private message (also echoed to us).
  Unsubscribe onPrivateMessage(void Function(PrivateMessage message) handler);

  /// `e2ee:public_key` — relayed public key from another user.
  Unsubscribe onE2eePublicKey(void Function(E2eePublicKeyRelay relay) handler);

  /// `e2ee:mlkem_ct` — relayed protocol-v1 ML-KEM ciphertext from another user.
  Unsubscribe onE2eeMlkemCt(void Function(E2eeMlkemCtRelay relay) handler);

  /// `delivery_failed` — a private message could not be delivered.
  Unsubscribe onDeliveryFailed(void Function(DeliveryFailedPayload payload) handler);

  /// `message_rejected` — the server rejected an outbound payload.
  Unsubscribe onMessageRejected(void Function(MessageRejectedPayload payload) handler);

  /// `error` — free-form server error (e.g. guest username taken).
  Unsubscribe onError(void Function(ErrorPayload payload) handler);

  /// `register_success` — account created; we are now logged in.
  Unsubscribe onRegisterSuccess(void Function(AuthResult result) handler);

  /// `register_error` — account creation failed.
  Unsubscribe onRegisterError(void Function(AuthResult result) handler);

  /// `login_success` — authentication succeeded.
  Unsubscribe onLoginSuccess(void Function(AuthResult result) handler);

  /// `login_error` — authentication failed.
  Unsubscribe onLoginError(void Function(AuthResult result) handler);

  /// `group:created` — a group we belong to was created/updated.
  Unsubscribe onGroupCreated(void Function(GroupInfo group) handler);

  /// `group:created_error` — group creation failed.
  Unsubscribe onGroupCreatedError(void Function(GroupErrorPayload payload) handler);

  /// `group:message` — an encrypted group message (also echoed to us).
  Unsubscribe onGroupMessage(void Function(GroupMessage message) handler);

  /// `group:message_delivery_failed` — a group message was rejected.
  Unsubscribe onGroupMessageDeliveryFailed(void Function(GroupErrorPayload payload) handler);

  /// `users:directory` — every known username, sent as a snapshot on join.
  Unsubscribe onUsersDirectory(void Function(List<String> usernames) handler);

  /// `group:member:removed` — we were removed from a group.
  Unsubscribe onGroupMemberRemoved(void Function(GroupMemberRemovedPayload payload) handler);

  /// `group:kick:tally` — the current vote-kick tally for a group.
  Unsubscribe onGroupKickTally(void Function(KickTally tally) handler);

  /// `media:token` — bearer token for the `/media` HTTP endpoints.
  Unsubscribe onMediaToken(void Function(MediaTokenPayload payload) handler);

  /// `typing:changed` — someone started/stopped typing in a conversation.
  Unsubscribe onTypingChanged(void Function(TypingChangedPayload payload) handler);

  /// `receipt:read` — a peer marked their side of a DM read.
  Unsubscribe onReceiptRead(void Function(ReceiptReadRelay payload) handler);

  /// `message:reacted` — a reaction was added/removed on a message.
  Unsubscribe onMessageReacted(void Function(MessageReactedPayload payload) handler);

  /// `message:edited` — an author replaced a message body.
  Unsubscribe onMessageEdited(void Function(MessageEditedPayload payload) handler);

  /// `message:deleted` — an author tombstoned a message.
  Unsubscribe onMessageDeleted(void Function(MessageDeletedPayload payload) handler);

  /// `profile:updated` — a user changed their display name/status.
  Unsubscribe onProfileUpdated(void Function(ProfileUpdatedPayload payload) handler);

  /// `poll:voted` — someone's vote on a poll was relayed (incl. our echo).
  Unsubscribe onPollVoted(void Function(PollVotedPayload payload) handler);

  /// `poll:closed` — a poll was closed by its author.
  Unsubscribe onPollClosed(void Function(PollClosedPayload payload) handler);

  // ── Item 12: invites, joins, roles, announce, reports ──
  Unsubscribe onGroupInviteCreated(
    void Function(GroupInviteCreatedPayload payload) handler,
  );
  Unsubscribe onGroupInviteListResult(
    void Function(GroupInviteListResultPayload payload) handler,
  );
  Unsubscribe onGroupJoined(void Function(GroupJoinResultPayload payload) handler);
  Unsubscribe onGroupJoinError(void Function(GroupJoinErrorPayload payload) handler);
  Unsubscribe onGroupJoinRequested(
    void Function(GroupJoinRequestedPayload payload) handler,
  );
  Unsubscribe onGroupJoinRequestsResult(
    void Function(GroupJoinRequestsResultPayload payload) handler,
  );
  Unsubscribe onGroupJoinDecided(
    void Function(GroupJoinDecidedPayload payload) handler,
  );
  Unsubscribe onReportAcked(void Function() handler);

  /// `group:updated` — full group state after a metadata change (spec A).
  Unsubscribe onGroupUpdated(void Function(GroupUpdatedPayload payload) handler);

  /// `group:selfdestruct:changed` — full-state rule apply (Item 15.2).
  Unsubscribe onGroupSelfDestructChanged(
    void Function(GroupSelfDestructChangedPayload payload) handler,
  );

  /// `group:deleted` — the sweeper purged the room (Item 15.2).
  Unsubscribe onGroupDeleted(void Function(GroupDeletedPayload payload) handler);

  /// `message:pinned` — a pin/unpin was relayed to conversation members.
  Unsubscribe onMessagePinned(void Function(MessagePinnedPayload payload) handler);

  /// `presence:update` — one user's socket became active again.
  Unsubscribe onPresenceUpdate(void Function(PresenceUpdatePayload payload) handler);

  /// `disappearing:changed` — a conversation's timer changed (spec C).
  Unsubscribe onDisappearingChanged(void Function(DisappearingChangedPayload payload) handler);

  /// `notice` — direct notice to the affected user (Tier-4).
  Unsubscribe onNotice(void Function(NoticePayload payload) handler);

  /// `call:offer` — someone is calling us; carries the remote SDP offer.
  Unsubscribe onCallOffer(void Function(CallOfferRelay relay) handler);

  /// `call:answer` — the callee accepted; carries the remote SDP answer.
  Unsubscribe onCallAnswer(void Function(CallAnswerRelay relay) handler);

  /// `call:ice` — one ICE candidate from the call peer.
  Unsubscribe onCallIce(void Function(CallIceRelay relay) handler);

  /// `call:end` — the peer hung up.
  Unsubscribe onCallEnd(void Function(CallEndRelay relay) handler);

  /// `call:reject` — the peer declined our call.
  Unsubscribe onCallReject(void Function(CallEndRelay relay) handler);

  /// `group_call:roster` — peers already in a mesh call when we join.
  Unsubscribe onGroupCallRoster(void Function(GroupCallRosterPayload payload) handler);

  /// `group_call:joined` — someone entered our mesh call.
  Unsubscribe onGroupCallJoined(void Function(GroupCallJoinedPayload payload) handler);

  /// `group_call:left` — someone (possibly us) left the mesh call.
  Unsubscribe onGroupCallLeft(void Function(GroupCallLeftPayload payload) handler);

  /// `group_call:offer` — a peer offers us a mesh peer connection.
  Unsubscribe onGroupCallOffer(void Function(GroupCallOfferRelay relay) handler);

  /// `group_call:answer` — a peer answered our mesh offer.
  Unsubscribe onGroupCallAnswer(void Function(GroupCallAnswerRelay relay) handler);

  /// `group_call:ice` — one ICE candidate from a mesh call peer.
  Unsubscribe onGroupCallIce(void Function(GroupCallIceRelay relay) handler);

  /// `group_call:sfu_credentials` — LiveKit URL + token for an SFU room.
  Unsubscribe onGroupCallSfuCredentials(void Function(SfuCredentialsPayload payload) handler);

  /// Inbound `call:chat` — echoed to the sender as well (Item 13).
  Unsubscribe onCallChat(void Function(CallChatRelay relay) handler);

  /// Inbound `group_call:chat` — echoed to the sender as well.
  Unsubscribe onGroupCallChat(void Function(GroupCallChatRelay relay) handler);

  /// Inbound `call:hand` — echoed to the sender as well.
  Unsubscribe onCallHand(void Function(CallHandRelay relay) handler);

  /// Inbound `group_call:hand` — fanned out to every member including the
  /// sender.
  Unsubscribe onGroupCallHand(void Function(GroupCallHandRelay relay) handler);

  /// Inbound `group_call:key` — transient SFU key envelope relay.
  Unsubscribe onGroupCallKey(void Function(GroupCallKeyRelay relay) handler);

  /// Inbound `group_call:hand_state` — hand snapshot for SFU joiners.
  Unsubscribe onGroupCallHandState(
    void Function(GroupCallHandStatePayload payload) handler,
  );

  // ── Item 14: devices, pairing, linked login, push ──

  /// Inbound `device:list:result` — our own device rows (no tokens).
  Unsubscribe onDeviceListResult(
    void Function(DeviceListResultPayload payload) handler,
  );

  /// Inbound `device:revoked` — one of our rows was revoked (kick).
  Unsubscribe onDeviceRevoked(void Function(DeviceRevokePayload payload) handler);

  /// Inbound `device:pair:created` — pairing session open (code + expiry).
  Unsubscribe onDevicePairCreated(
    void Function(DevicePairCreatedPayload payload) handler,
  );

  /// Inbound `device:pair:accepted` — the secondary entered our code.
  Unsubscribe onDevicePairAccepted(
    void Function(DevicePairAcceptedPayload payload) handler,
  );

  /// Inbound `device:pair:request` — the secondary wants to link.
  Unsubscribe onDevicePairRequest(
    void Function(DevicePairRequestPayload payload) handler,
  );

  /// Inbound `device:pair:approved` — pairing completed.
  Unsubscribe onDevicePairApproved(
    void Function(PairingIdPayload payload) handler,
  );

  /// Inbound `device:pair:denied` — pairing refused or cancelled.
  Unsubscribe onDevicePairDenied(void Function(PairingIdPayload payload) handler);

  /// Inbound `device:pair:status:result` — pending/approved/denied/expired.
  Unsubscribe onDevicePairStatusResult(
    void Function(DevicePairStatusResultPayload payload) handler,
  );

  /// Inbound `device:login_success` — linked-device session established.
  Unsubscribe onDeviceLoginSuccess(
    void Function(DeviceLoginSuccessPayload payload) handler,
  );

  /// Inbound `device:login_error` — linked-device login rejected.
  Unsubscribe onDeviceLoginError(
    void Function(DeviceLoginErrorPayload payload) handler,
  );

  /// Inbound `push:result` — ack for `push:register` / `push:set`.
  Unsubscribe onPushResult(void Function(PushResultPayload payload) handler);

  // ── Connection lifecycle listeners ─────────────────────────────────────

  /// Socket.IO `connect` — also fires on every successful reconnect.
  Unsubscribe onConnect(void Function() handler);

  /// Socket.IO `disconnect`.
  Unsubscribe onDisconnect(void Function() handler);

  /// Socket.IO `connect_error`.
  Unsubscribe onConnectError(void Function() handler);

  /// Manager `reconnect_attempt` — emitted before each retry.
  Unsubscribe onReconnectAttempt(void Function() handler);
}

/// Real [SocketService] backed by `socket_io_client`.
class IoSocketService implements SocketService {
  IoSocketService({required String url}) : _socket = _buildSocket(url);

  final sio.Socket _socket;

  static sio.Socket _buildSocket(String url) {
    final options = sio.OptionBuilder()
      // Each SocketService must own a dedicated connection: `sio.io()`
      // multiplexes by URL and would otherwise hand every controller the
      // same shared socket (breaking multi-client use in one process).
      ..enableForceNew()
      ..setPath('/socket.io/')
      ..setTransports(const <String>['websocket', 'polling'])
      ..disableAutoConnect();
    return sio.io(url, options.build());
  }

  // ── Connection lifecycle ───────────────────────────────────────────────

  @override
  bool get isConnected => _socket.connected;

  @override
  void connect() {
    _socket.connect();
  }

  @override
  void disconnect() {
    _socket.disconnect();
  }

  // ── Outbound ───────────────────────────────────────────────────────────

  @override
  void sendUserJoin(UserJoinPayload payload) {
    _socket.emit(ChatEvents.userJoin, payload.toJson());
  }

  @override
  void sendMessageSend(EncryptedMessagePayload payload) {
    _socket.emit(ChatEvents.messageSend, payload.toJson());
  }

  @override
  void sendE2eePublicKey(E2eePublicKeyPayload payload) {
    _socket.emit(ChatEvents.e2eePublicKey, payload.toJson());
  }

  @override
  void sendE2eeMlkemCt(E2eeMlkemCtPayload payload) {
    _socket.emit(ChatEvents.e2eeMlkemCt, payload.toJson());
  }

  @override
  void sendRegister(RegisterPayload payload) {
    _socket.emit(ChatEvents.userRegister, payload.toJson());
  }

  @override
  void sendLogin(LoginPayload payload) {
    _socket.emit(ChatEvents.userLogin, payload.toJson());
  }

  @override
  void sendGroupCreate(GroupCreatePayload payload) {
    _socket.emit(ChatEvents.groupCreate, payload.toJson());
  }

  @override
  void sendGroupMessage(GroupEncryptedPayload payload) {
    _socket.emit(ChatEvents.groupMessageSend, payload.toJson());
  }

  @override
  void sendGroupMemberAdd(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupMemberAdd, payload.toJson());
  }

  @override
  void sendGroupMemberRemove(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupMemberRemove, payload.toJson());
  }

  @override
  void sendGroupKickVote(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupKickVote, payload.toJson());
  }

  @override
  void sendTypingSend(TypingSendPayload payload) {
    _socket.emit(ChatEvents.typingSend, payload.toJson());
  }

  @override
  void sendReceiptRead(ReceiptReadPayload payload) {
    _socket.emit(ChatEvents.receiptRead, payload.toJson());
  }

  @override
  void sendReact(MessageReactPayload payload) {
    _socket.emit(ChatEvents.messageReact, payload.toJson());
  }

  @override
  void sendEdit(MessageEditPayload payload) {
    _socket.emit(ChatEvents.messageEdit, payload.toJson());
  }

  @override
  void sendDelete(MessageDeletePayload payload) {
    _socket.emit(ChatEvents.messageDelete, payload.toJson());
  }

  @override
  void sendProfileUpdate(ProfileUpdatePayload payload) {
    _socket.emit(ChatEvents.profileUpdate, payload.toJson());
  }

  @override
  void sendPollVote(PollVotePayload payload) {
    _socket.emit(ChatEvents.pollVote, payload.toJson());
  }

  @override
  void sendPollClose(PollClosePayload payload) {
    _socket.emit(ChatEvents.pollClose, payload.toJson());
  }

  @override
  void sendGroupUpdate(GroupUpdatePayload payload) {
    _socket.emit(ChatEvents.groupUpdate, payload.toJson());
  }

  @override
  void sendGroupSelfDestructSet(GroupSelfDestructSetPayload payload) {
    _socket.emit(ChatEvents.groupSelfDestructSet, payload.toJson());
  }

  @override
  void sendPin(MessagePinPayload payload) {
    _socket.emit(ChatEvents.messagePin, payload.toJson());
  }

  @override
  void sendDisappearingSet(DisappearingSetPayload payload) {
    _socket.emit(ChatEvents.disappearingSet, payload.toJson());
  }

  @override
  void sendGroupMemberPromote(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupMemberPromote, payload.toJson());
  }

  @override
  void sendGroupMemberDemote(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupMemberDemote, payload.toJson());
  }

  @override
  void sendRedact(MessageDeletePayload payload) {
    _socket.emit(ChatEvents.messageRedact, payload.toJson());
  }

  @override
  void sendKickReset(GroupTargetPayload payload) {
    _socket.emit(ChatEvents.groupKickReset, payload.toJson());
  }

  // ── Item 12: invites, joins, roles, announce, reports ──

  @override
  void sendGroupMemberRole(GroupRoleSetPayload payload) {
    _socket.emit(ChatEvents.groupMemberRole, payload.toJson());
  }

  @override
  void sendGroupAnnounceSet(GroupAnnounceSetPayload payload) {
    _socket.emit(ChatEvents.groupAnnounceSet, payload.toJson());
  }

  @override
  void sendGroupInviteCreate(GroupInviteCreatePayload payload) {
    _socket.emit(ChatEvents.groupInviteCreate, payload.toJson());
  }

  @override
  void sendGroupInviteList(GroupInviteListPayload payload) {
    _socket.emit(ChatEvents.groupInviteList, payload.toJson());
  }

  @override
  void sendGroupInviteRevoke(GroupInviteRevokePayload payload) {
    _socket.emit(ChatEvents.groupInviteRevoke, payload.toJson());
  }

  @override
  void sendGroupJoin(GroupJoinPayload payload) {
    _socket.emit(ChatEvents.groupJoin, payload.toJson());
  }

  @override
  void sendGroupJoinRequests(GroupJoinRequestsPayload payload) {
    _socket.emit(ChatEvents.groupJoinRequests, payload.toJson());
  }

  @override
  void sendGroupJoinDecide(GroupJoinDecidePayload payload) {
    _socket.emit(ChatEvents.groupJoinDecide, payload.toJson());
  }

  @override
  void sendReport(ReportSendPayload payload) {
    _socket.emit(ChatEvents.reportSend, payload.toJson());
  }

  // ── Item 14: devices, pairing, linked login, push ──

  @override
  void sendDeviceList() {
    _socket.emit(ChatEvents.deviceList);
  }

  @override
  void sendDeviceRevoke(DeviceRevokePayload payload) {
    _socket.emit(ChatEvents.deviceRevoke, payload.toJson());
  }

  @override
  void sendDevicePairCreate(DevicePairCreatePayload payload) {
    _socket.emit(ChatEvents.devicePairCreate, payload.toJson());
  }

  @override
  void sendDevicePairAccept(DevicePairAcceptPayload payload) {
    _socket.emit(ChatEvents.devicePairAccept, payload.toJson());
  }

  @override
  void sendDevicePairApprove(DevicePairApprovePayload payload) {
    _socket.emit(ChatEvents.devicePairApprove, payload.toJson());
  }

  @override
  void sendDevicePairDeny(PairingIdPayload payload) {
    _socket.emit(ChatEvents.devicePairDeny, payload.toJson());
  }

  @override
  void sendDevicePairStatus(PairingIdPayload payload) {
    _socket.emit(ChatEvents.devicePairStatus, payload.toJson());
  }

  @override
  void sendDeviceLogin(DeviceLoginPayload payload) {
    _socket.emit(ChatEvents.deviceLogin, payload.toJson());
  }

  @override
  void sendPushRegister(PushRegisterPayload payload) {
    _socket.emit(ChatEvents.pushRegister, payload.toJson());
  }

  @override
  void sendPushSet(PushSetPayload payload) {
    _socket.emit(ChatEvents.pushSet, payload.toJson());
  }

  @override
  void sendAuthLogout() {
    _socket.emit(ChatEvents.authLogout, <String, dynamic>{});
  }

  @override
  void sendCallOffer(CallOfferPayload payload) {
    _socket.emit(ChatEvents.callOffer, payload.toJson());
  }

  @override
  void sendCallAnswer(CallAnswerPayload payload) {
    _socket.emit(ChatEvents.callAnswer, payload.toJson());
  }

  @override
  void sendCallIce(CallIcePayload payload) {
    _socket.emit(ChatEvents.callIce, payload.toJson());
  }

  @override
  void sendCallEnd(CallEndPayload payload) {
    _socket.emit(ChatEvents.callEnd, payload.toJson());
  }

  @override
  void sendCallReject(CallEndPayload payload) {
    _socket.emit(ChatEvents.callReject, payload.toJson());
  }

  @override
  void sendGroupTopology(GroupTopologyPayload payload) {
    _socket.emit(ChatEvents.groupTopology, payload.toJson());
  }

  @override
  void sendNotifPrefsSet(NotifPrefsSetPayload payload) {
    _socket.emit(ChatEvents.notifPrefsSet, payload.toJson());
  }

  @override
  Unsubscribe onNotifPrefsResult(void Function(NotifPrefsResultPayload payload) handler) {
    return _on(ChatEvents.notifPrefsResult, (data) {
      handler(NotifPrefsResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  void sendStarMessage(MessageStarPayload payload) {
    _socket.emit(ChatEvents.messageStar, payload.toJson());
  }

  @override
  void sendStarredList() {
    _socket.emit(ChatEvents.starredList, <String, dynamic>{});
  }

  @override
  Unsubscribe onStarredResult(void Function(StarredResultPayload payload) handler) {
    return _on(ChatEvents.starredResult, (data) {
      handler(StarredResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  void sendGroupPersistentSet(GroupPersistentPayload payload) {
    _socket.emit(ChatEvents.groupPersistentSet, payload.toJson());
  }

  @override
  void sendGroupHistory(GroupHistoryPayload payload) {
    _socket.emit(ChatEvents.groupHistory, payload.toJson());
  }

  @override
  void sendGroupCallJoin(GroupCallJoinPayload payload) {
    _socket.emit(ChatEvents.groupCallJoin, payload.toJson());
  }

  @override
  void sendGroupCallLeave(GroupCallLeavePayload payload) {
    _socket.emit(ChatEvents.groupCallLeave, payload.toJson());
  }

  @override
  void sendGroupCallOffer(GroupCallOfferPayload payload) {
    _socket.emit(ChatEvents.groupCallOffer, payload.toJson());
  }

  @override
  void sendGroupCallAnswer(GroupCallAnswerPayload payload) {
    _socket.emit(ChatEvents.groupCallAnswer, payload.toJson());
  }

  @override
  void sendGroupCallIce(GroupCallIcePayload payload) {
    _socket.emit(ChatEvents.groupCallIce, payload.toJson());
  }

  @override
  void sendGroupCallSfuToken(GroupCallSfuTokenPayload payload) {
    _socket.emit(ChatEvents.groupCallSfuToken, payload.toJson());
  }

  @override
  void sendCallChat(CallChatPayload payload) {
    _socket.emit(ChatEvents.callChat, payload.toJson());
  }

  @override
  void sendGroupCallChat(GroupCallChatPayload payload) {
    _socket.emit(ChatEvents.groupCallChat, payload.toJson());
  }

  @override
  void sendCallHand(CallHandPayload payload) {
    _socket.emit(ChatEvents.callHand, payload.toJson());
  }

  @override
  void sendGroupCallHand(GroupCallHandPayload payload) {
    _socket.emit(ChatEvents.groupCallHand, payload.toJson());
  }

  @override
  void sendGroupCallKey(GroupCallKeyPayload payload) {
    _socket.emit(ChatEvents.groupCallKey, payload.toJson());
  }

  // ── Inbound ────────────────────────────────────────────────────────────

  @override
  Unsubscribe onUserJoined(void Function(UserInfo user) handler) {
    return _on(ChatEvents.userJoined, (payload) {
      handler(UserInfo.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onUserLeft(void Function(UserLeftPayload payload) handler) {
    return _on(ChatEvents.userLeft, (data) {
      handler(UserLeftPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onActiveUsers(void Function(List<UserInfo> users) handler) {
    return _on(ChatEvents.activeUsers, (payload) {
      handler(_readList(payload, UserInfo.fromJson));
    });
  }

  @override
  Unsubscribe onActiveGroups(void Function(List<GroupInfo> groups) handler) {
    return _on(ChatEvents.activeGroups, (payload) {
      handler(_readList(payload, GroupInfo.fromJson));
    });
  }

  @override
  Unsubscribe onPrivateMessage(void Function(PrivateMessage message) handler) {
    return _on(ChatEvents.privateMessage, (payload) {
      handler(PrivateMessage.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onE2eePublicKey(void Function(E2eePublicKeyRelay relay) handler) {
    return _on(ChatEvents.e2eePublicKey, (payload) {
      handler(E2eePublicKeyRelay.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onE2eeMlkemCt(void Function(E2eeMlkemCtRelay relay) handler) {
    return _on(ChatEvents.e2eeMlkemCt, (payload) {
      handler(E2eeMlkemCtRelay.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onDeliveryFailed(void Function(DeliveryFailedPayload payload) handler) {
    return _on(ChatEvents.deliveryFailed, (data) {
      handler(DeliveryFailedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMessageRejected(void Function(MessageRejectedPayload payload) handler) {
    return _on(ChatEvents.messageRejected, (data) {
      handler(MessageRejectedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onError(void Function(ErrorPayload payload) handler) {
    return _on(ChatEvents.error, (data) {
      handler(ErrorPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onRegisterSuccess(void Function(AuthResult result) handler) {
    return _on(ChatEvents.registerSuccess, (payload) {
      handler(AuthResult.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onRegisterError(void Function(AuthResult result) handler) {
    return _on(ChatEvents.registerError, (payload) {
      handler(AuthResult.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onLoginSuccess(void Function(AuthResult result) handler) {
    return _on(ChatEvents.loginSuccess, (payload) {
      handler(AuthResult.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onLoginError(void Function(AuthResult result) handler) {
    return _on(ChatEvents.loginError, (payload) {
      handler(AuthResult.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onGroupCreated(void Function(GroupInfo group) handler) {
    return _on(ChatEvents.groupCreated, (payload) {
      handler(GroupInfo.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onGroupCreatedError(void Function(GroupErrorPayload payload) handler) {
    return _on(ChatEvents.groupCreatedError, (data) {
      handler(GroupErrorPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupMessage(void Function(GroupMessage message) handler) {
    return _on(ChatEvents.groupMessage, (payload) {
      handler(GroupMessage.fromJson(asJsonMap(payload)));
    });
  }

  @override
  Unsubscribe onGroupMessageDeliveryFailed(void Function(GroupErrorPayload payload) handler) {
    return _on(ChatEvents.groupMessageDeliveryFailed, (data) {
      handler(GroupErrorPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onUsersDirectory(void Function(List<String> usernames) handler) {
    return _on(ChatEvents.usersDirectory, (payload) {
      handler(<String>[
        for (final entry in readList(payload)) readString(entry),
      ]);
    });
  }

  @override
  Unsubscribe onGroupMemberRemoved(void Function(GroupMemberRemovedPayload payload) handler) {
    return _on(ChatEvents.groupMemberRemoved, (data) {
      handler(GroupMemberRemovedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupKickTally(void Function(KickTally tally) handler) {
    return _on(ChatEvents.groupKickTally, (data) {
      handler(KickTally.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMediaToken(void Function(MediaTokenPayload payload) handler) {
    return _on(ChatEvents.mediaToken, (data) {
      handler(MediaTokenPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onTypingChanged(void Function(TypingChangedPayload payload) handler) {
    return _on(ChatEvents.typingChanged, (data) {
      handler(TypingChangedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onReceiptRead(void Function(ReceiptReadRelay payload) handler) {
    return _on(ChatEvents.receiptReadIn, (data) {
      handler(ReceiptReadRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMessageReacted(void Function(MessageReactedPayload payload) handler) {
    return _on(ChatEvents.messageReacted, (data) {
      handler(MessageReactedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMessageEdited(void Function(MessageEditedPayload payload) handler) {
    return _on(ChatEvents.messageEdited, (data) {
      handler(MessageEditedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMessageDeleted(void Function(MessageDeletedPayload payload) handler) {
    return _on(ChatEvents.messageDeleted, (data) {
      handler(MessageDeletedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onProfileUpdated(void Function(ProfileUpdatedPayload payload) handler) {
    return _on(ChatEvents.profileUpdated, (data) {
      handler(ProfileUpdatedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onPollVoted(void Function(PollVotedPayload payload) handler) {
    return _on(ChatEvents.pollVoted, (data) {
      handler(PollVotedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onPollClosed(void Function(PollClosedPayload payload) handler) {
    return _on(ChatEvents.pollClosed, (data) {
      handler(PollClosedPayload.fromJson(asJsonMap(data)));
    });
  }

  // ── Item 12: invites, joins, roles, announce, reports ──

  @override
  Unsubscribe onGroupInviteCreated(
    void Function(GroupInviteCreatedPayload payload) handler,
  ) {
    return _on(ChatEvents.groupInviteCreated, (data) {
      handler(GroupInviteCreatedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupInviteListResult(
    void Function(GroupInviteListResultPayload payload) handler,
  ) {
    return _on(ChatEvents.groupInviteListResult, (data) {
      handler(GroupInviteListResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupJoined(void Function(GroupJoinResultPayload payload) handler) {
    return _on(ChatEvents.groupJoined, (data) {
      handler(GroupJoinResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupJoinError(void Function(GroupJoinErrorPayload payload) handler) {
    return _on(ChatEvents.groupJoinError, (data) {
      handler(GroupJoinErrorPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupJoinRequested(
    void Function(GroupJoinRequestedPayload payload) handler,
  ) {
    return _on(ChatEvents.groupJoinRequested, (data) {
      handler(GroupJoinRequestedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupJoinRequestsResult(
    void Function(GroupJoinRequestsResultPayload payload) handler,
  ) {
    return _on(ChatEvents.groupJoinRequestsResult, (data) {
      handler(GroupJoinRequestsResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupJoinDecided(
    void Function(GroupJoinDecidedPayload payload) handler,
  ) {
    return _on(ChatEvents.groupJoinDecided, (data) {
      handler(GroupJoinDecidedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onReportAcked(void Function() handler) {
    return _on(ChatEvents.reportAcked, (_) => handler());
  }

  @override
  Unsubscribe onGroupUpdated(void Function(GroupUpdatedPayload payload) handler) {
    return _on(ChatEvents.groupUpdated, (data) {
      handler(GroupUpdatedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupSelfDestructChanged(
    void Function(GroupSelfDestructChangedPayload payload) handler,
  ) {
    return _on(ChatEvents.groupSelfDestructChanged, (data) {
      handler(GroupSelfDestructChangedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupDeleted(void Function(GroupDeletedPayload payload) handler) {
    return _on(ChatEvents.groupDeleted, (data) {
      handler(GroupDeletedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupHistoryResult(
    void Function(GroupHistoryResultPayload payload) handler,
  ) {
    return _on(ChatEvents.groupHistoryResult, (data) {
      handler(GroupHistoryResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onMessagePinned(void Function(MessagePinnedPayload payload) handler) {
    return _on(ChatEvents.messagePinned, (data) {
      handler(MessagePinnedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onPresenceUpdate(void Function(PresenceUpdatePayload payload) handler) {
    return _on(ChatEvents.presenceUpdate, (data) {
      handler(PresenceUpdatePayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDisappearingChanged(void Function(DisappearingChangedPayload payload) handler) {
    return _on(ChatEvents.disappearingChanged, (data) {
      handler(DisappearingChangedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onNotice(void Function(NoticePayload payload) handler) {
    return _on(ChatEvents.notice, (data) {
      handler(NoticePayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallOffer(void Function(CallOfferRelay relay) handler) {
    return _on(ChatEvents.callOffer, (data) {
      handler(CallOfferRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallAnswer(void Function(CallAnswerRelay relay) handler) {
    return _on(ChatEvents.callAnswer, (data) {
      handler(CallAnswerRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallIce(void Function(CallIceRelay relay) handler) {
    return _on(ChatEvents.callIce, (data) {
      handler(CallIceRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallEnd(void Function(CallEndRelay relay) handler) {
    return _on(ChatEvents.callEnd, (data) {
      handler(CallEndRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallReject(void Function(CallEndRelay relay) handler) {
    return _on(ChatEvents.callReject, (data) {
      handler(CallEndRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallRoster(void Function(GroupCallRosterPayload payload) handler) {
    return _on(ChatEvents.groupCallRoster, (data) {
      handler(GroupCallRosterPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallJoined(void Function(GroupCallJoinedPayload payload) handler) {
    return _on(ChatEvents.groupCallJoined, (data) {
      handler(GroupCallJoinedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallLeft(void Function(GroupCallLeftPayload payload) handler) {
    return _on(ChatEvents.groupCallLeft, (data) {
      handler(GroupCallLeftPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallOffer(void Function(GroupCallOfferRelay relay) handler) {
    return _on(ChatEvents.groupCallOffer, (data) {
      handler(GroupCallOfferRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallAnswer(void Function(GroupCallAnswerRelay relay) handler) {
    return _on(ChatEvents.groupCallAnswer, (data) {
      handler(GroupCallAnswerRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallIce(void Function(GroupCallIceRelay relay) handler) {
    return _on(ChatEvents.groupCallIce, (data) {
      handler(GroupCallIceRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallSfuCredentials(void Function(SfuCredentialsPayload payload) handler) {
    return _on(ChatEvents.groupCallSfuCredentials, (data) {
      handler(SfuCredentialsPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallChat(void Function(CallChatRelay relay) handler) {
    return _on(ChatEvents.callChat, (data) {
      handler(CallChatRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallChat(void Function(GroupCallChatRelay relay) handler) {
    return _on(ChatEvents.groupCallChat, (data) {
      handler(GroupCallChatRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onCallHand(void Function(CallHandRelay relay) handler) {
    return _on(ChatEvents.callHand, (data) {
      handler(CallHandRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallHand(void Function(GroupCallHandRelay relay) handler) {
    return _on(ChatEvents.groupCallHand, (data) {
      handler(GroupCallHandRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallKey(void Function(GroupCallKeyRelay relay) handler) {
    return _on(ChatEvents.groupCallKey, (data) {
      handler(GroupCallKeyRelay.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onGroupCallHandState(
    void Function(GroupCallHandStatePayload payload) handler,
  ) {
    return _on(ChatEvents.groupCallHandState, (data) {
      handler(GroupCallHandStatePayload.fromJson(asJsonMap(data)));
    });
  }

  // ── Item 14: devices, pairing, linked login, push ──

  @override
  Unsubscribe onDeviceListResult(
    void Function(DeviceListResultPayload payload) handler,
  ) {
    return _on(ChatEvents.deviceListResult, (data) {
      handler(DeviceListResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDeviceRevoked(void Function(DeviceRevokePayload payload) handler) {
    return _on(ChatEvents.deviceRevoked, (data) {
      handler(DeviceRevokePayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairCreated(
    void Function(DevicePairCreatedPayload payload) handler,
  ) {
    return _on(ChatEvents.devicePairCreated, (data) {
      handler(DevicePairCreatedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairAccepted(
    void Function(DevicePairAcceptedPayload payload) handler,
  ) {
    return _on(ChatEvents.devicePairAccepted, (data) {
      handler(DevicePairAcceptedPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairRequest(
    void Function(DevicePairRequestPayload payload) handler,
  ) {
    return _on(ChatEvents.devicePairRequest, (data) {
      handler(DevicePairRequestPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairApproved(void Function(PairingIdPayload payload) handler) {
    return _on(ChatEvents.devicePairApproved, (data) {
      handler(PairingIdPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairDenied(void Function(PairingIdPayload payload) handler) {
    return _on(ChatEvents.devicePairDenied, (data) {
      handler(PairingIdPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDevicePairStatusResult(
    void Function(DevicePairStatusResultPayload payload) handler,
  ) {
    return _on(ChatEvents.devicePairStatusResult, (data) {
      handler(DevicePairStatusResultPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDeviceLoginSuccess(
    void Function(DeviceLoginSuccessPayload payload) handler,
  ) {
    return _on(ChatEvents.deviceLoginSuccess, (data) {
      handler(DeviceLoginSuccessPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onDeviceLoginError(
    void Function(DeviceLoginErrorPayload payload) handler,
  ) {
    return _on(ChatEvents.deviceLoginError, (data) {
      handler(DeviceLoginErrorPayload.fromJson(asJsonMap(data)));
    });
  }

  @override
  Unsubscribe onPushResult(void Function(PushResultPayload payload) handler) {
    return _on(ChatEvents.pushResult, (data) {
      handler(PushResultPayload.fromJson(asJsonMap(data)));
    });
  }

  // ── Connection lifecycle listeners ─────────────────────────────────────

  @override
  Unsubscribe onConnect(void Function() handler) {
    return _onLifecycle(ChatEvents.connect, handler);
  }

  @override
  Unsubscribe onDisconnect(void Function() handler) {
    return _onLifecycle(ChatEvents.disconnect, handler);
  }

  @override
  Unsubscribe onConnectError(void Function() handler) {
    return _onLifecycle(ChatEvents.connectError, handler);
  }

  @override
  Unsubscribe onReconnectAttempt(void Function() handler) {
    // `reconnect_attempt` is emitted by the Manager, not the Socket.
    final off = _socket.io.on(ChatEvents.reconnectAttempt, (_) => handler());
    return () => off();
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /// Subscribes [handler] to [event], parsing the raw payload first.
  Unsubscribe _on(String event, void Function(Object? payload) handler) {
    final off = _socket.on(event, (dynamic data) => handler(data));
    return () => off();
  }

  /// Subscribes a payload-less lifecycle [handler] to [event].
  Unsubscribe _onLifecycle(String event, void Function() handler) {
    final off = _socket.on(event, (_) => handler());
    return () => off();
  }

  static List<T> _readList<T>(Object? payload, T Function(Map<String, dynamic>) parse) {
    return readList(payload).map((entry) => parse(asJsonMap(entry))).toList(growable: false);
  }
}
