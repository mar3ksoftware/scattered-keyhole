// Shared harness for the UI widget tests: an in-memory SocketService, a
// controller factory, and small helpers to drive auth/roster state and set
// the logical screen size (phone vs tablet).
//
// Not suffixed with `_test.dart` so `flutter test` does not run it directly.

import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/main.dart';
import 'package:scattered_keyhole/src/calls/call_transport.dart';
import 'package:scattered_keyhole/src/calls/sfu_transport.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/state/audio_settings.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/net/media_client.dart';
import 'package:scattered_keyhole/src/net/socket_service.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// In-memory [SocketService] that records emits and lets tests fire inbound
/// events directly at the registered listeners. Mirrors the fake used by
/// `chat_controller_test.dart`.
class FakeSocketService implements SocketService {
  final List<(String, Object?)> emitted = <(String, Object?)>[];

  @override
  bool isConnected = false;

  bool connectCalled = false;
  bool disconnectCalled = false;

  final Map<String, List<void Function(Object?)>> _listeners =
      <String, List<void Function(Object?)>>{};

  /// Payloads recorded for [event], in emission order.
  List<Object?> payloadsOf(String event) {
    return <Object?>[
      for (final (name, payload) in emitted)
        if (name == event) payload,
    ];
  }

  /// How many times [event] was emitted.
  int countOf(String event) => payloadsOf(event).length;

  /// Simulates an inbound event (or a lifecycle event) arriving.
  void fire(String event, [Object? payload]) {
    if (event == ChatEvents.connect) isConnected = true;
    if (event == ChatEvents.disconnect || event == ChatEvents.connectError) {
      isConnected = false;
    }
    final handlers = _listeners[event];
    if (handlers == null) return;
    for (final handler in List<void Function(Object?)>.of(handlers)) {
      handler(payload);
    }
  }

  void fireGroupUpdated(GroupUpdatedPayload payload) =>
      fire(ChatEvents.groupUpdated, payload);

  void fireGroupSelfDestructChanged(GroupSelfDestructChangedPayload payload) =>
      fire(ChatEvents.groupSelfDestructChanged, payload);

  void fireGroupDeleted(GroupDeletedPayload payload) =>
      fire(ChatEvents.groupDeleted, payload);

  void fireMessagePinned(MessagePinnedPayload payload) =>
      fire(ChatEvents.messagePinned, payload);

  void fireDisappearingChanged(DisappearingChangedPayload payload) =>
      fire(ChatEvents.disappearingChanged, payload);

  void fireNotice(NoticePayload payload) =>
      fire(ChatEvents.notice, payload);

  Unsubscribe _register(String event, void Function(Object?) callback) {
    final list = _listeners.putIfAbsent(event, () => <void Function(Object?)>[]);
    list.add(callback);
    return () {
      list.remove(callback);
    };
  }

  void _record(String event, Object? payload) {
    emitted.add((event, payload));
  }

  // ── Connection lifecycle ───────────────────────────────────────────────

  @override
  void connect() {
    connectCalled = true;
    isConnected = true;
    // The real socket reports its connection asynchronously; do the same so
    // the controller lands in `connected` right after construction.
    fire(ChatEvents.connect);
  }

  @override
  void disconnect() {
    disconnectCalled = true;
    isConnected = false;
  }

  // ── Outbound ───────────────────────────────────────────────────────────

  @override
  void sendUserJoin(UserJoinPayload payload) => _record(ChatEvents.userJoin, payload);

  @override
  void sendMessageSend(EncryptedMessagePayload payload) =>
      _record(ChatEvents.messageSend, payload);

  @override
  void sendE2eePublicKey(E2eePublicKeyPayload payload) =>
      _record(ChatEvents.e2eePublicKey, payload);

  @override
  void sendE2eeMlkemCt(E2eeMlkemCtPayload payload) =>
      _record(ChatEvents.e2eeMlkemCt, payload);

  @override
  void sendRegister(RegisterPayload payload) => _record(ChatEvents.userRegister, payload);

  @override
  void sendLogin(LoginPayload payload) => _record(ChatEvents.userLogin, payload);

  @override
  void sendGroupCreate(GroupCreatePayload payload) =>
      _record(ChatEvents.groupCreate, payload);

  @override
  void sendGroupMessage(GroupEncryptedPayload payload) =>
      _record(ChatEvents.groupMessageSend, payload);

  @override
  void sendGroupMemberAdd(GroupTargetPayload payload) =>
      _record(ChatEvents.groupMemberAdd, payload);

  @override
  void sendGroupMemberRemove(GroupTargetPayload payload) =>
      _record(ChatEvents.groupMemberRemove, payload);

  @override
  void sendGroupKickVote(GroupTargetPayload payload) =>
      _record(ChatEvents.groupKickVote, payload);

  @override
  void sendTypingSend(TypingSendPayload payload) =>
      _record(ChatEvents.typingSend, payload);

  @override
  void sendReceiptRead(ReceiptReadPayload payload) =>
      _record(ChatEvents.receiptRead, payload);

  @override
  void sendReact(MessageReactPayload payload) => _record(ChatEvents.messageReact, payload);

  @override
  void sendEdit(MessageEditPayload payload) => _record(ChatEvents.messageEdit, payload);

  @override
  void sendDelete(MessageDeletePayload payload) =>
      _record(ChatEvents.messageDelete, payload);

  @override
  void sendProfileUpdate(ProfileUpdatePayload payload) =>
      _record(ChatEvents.profileUpdate, payload);

  @override
  void sendPollVote(PollVotePayload payload) =>
      _record(ChatEvents.pollVote, payload);

  @override
  void sendPollClose(PollClosePayload payload) =>
      _record(ChatEvents.pollClose, payload);

  @override
  void sendGroupUpdate(GroupUpdatePayload payload) =>
      _record(ChatEvents.groupUpdate, payload);

  @override
  void sendGroupSelfDestructSet(GroupSelfDestructSetPayload payload) =>
      _record(ChatEvents.groupSelfDestructSet, payload);

  @override
  void sendPin(MessagePinPayload payload) => _record(ChatEvents.messagePin, payload);

  @override
  void sendDisappearingSet(DisappearingSetPayload payload) =>
      _record(ChatEvents.disappearingSet, payload);

  @override
  void sendGroupMemberPromote(GroupTargetPayload payload) =>
      _record(ChatEvents.groupMemberPromote, payload);

  @override
  void sendGroupMemberDemote(GroupTargetPayload payload) =>
      _record(ChatEvents.groupMemberDemote, payload);

  @override
  void sendRedact(MessageDeletePayload payload) =>
      _record(ChatEvents.messageRedact, payload);

  @override
  void sendKickReset(GroupTargetPayload payload) =>
      _record(ChatEvents.groupKickReset, payload);

  @override
  void sendGroupMemberRole(GroupRoleSetPayload payload) =>
      _record(ChatEvents.groupMemberRole, payload);

  @override
  void sendGroupAnnounceSet(GroupAnnounceSetPayload payload) =>
      _record(ChatEvents.groupAnnounceSet, payload);

  @override
  void sendGroupInviteCreate(GroupInviteCreatePayload payload) =>
      _record(ChatEvents.groupInviteCreate, payload);

  @override
  void sendGroupInviteList(GroupInviteListPayload payload) =>
      _record(ChatEvents.groupInviteList, payload);

  @override
  void sendGroupInviteRevoke(GroupInviteRevokePayload payload) =>
      _record(ChatEvents.groupInviteRevoke, payload);

  @override
  void sendGroupJoin(GroupJoinPayload payload) =>
      _record(ChatEvents.groupJoin, payload);

  @override
  void sendGroupJoinRequests(GroupJoinRequestsPayload payload) =>
      _record(ChatEvents.groupJoinRequests, payload);

  @override
  void sendGroupJoinDecide(GroupJoinDecidePayload payload) =>
      _record(ChatEvents.groupJoinDecide, payload);

  @override
  void sendReport(ReportSendPayload payload) =>
      _record(ChatEvents.reportSend, payload);

  @override
  void sendCallOffer(CallOfferPayload payload) =>
      _record(ChatEvents.callOffer, payload);

  @override
  void sendCallAnswer(CallAnswerPayload payload) =>
      _record(ChatEvents.callAnswer, payload);

  @override
  void sendCallIce(CallIcePayload payload) =>
      _record(ChatEvents.callIce, payload);

  @override
  void sendCallEnd(CallEndPayload payload) =>
      _record(ChatEvents.callEnd, payload);

  @override
  void sendCallReject(CallEndPayload payload) =>
      _record(ChatEvents.callReject, payload);

  @override
  void sendGroupTopology(GroupTopologyPayload payload) =>
      _record(ChatEvents.groupTopology, payload);

  @override
  void sendNotifPrefsSet(NotifPrefsSetPayload payload) =>
      _record(ChatEvents.notifPrefsSet, payload);

  @override
  Unsubscribe onNotifPrefsResult(void Function(NotifPrefsResultPayload payload) handler) {
    return _register(ChatEvents.notifPrefsResult, (data) {
      handler(data! as NotifPrefsResultPayload);
    });
  }

  @override
  void sendStarMessage(MessageStarPayload payload) =>
      _record(ChatEvents.messageStar, payload);

  @override
  void sendStarredList() => _record(ChatEvents.starredList, null);

  @override
  Unsubscribe onStarredResult(void Function(StarredResultPayload payload) handler) {
    return _register(ChatEvents.starredResult, (data) {
      handler(data! as StarredResultPayload);
    });
  }

  @override
  void sendGroupPersistentSet(GroupPersistentPayload payload) =>
      _record(ChatEvents.groupPersistentSet, payload);

  @override
  void sendGroupHistory(GroupHistoryPayload payload) =>
      _record(ChatEvents.groupHistory, payload);

  @override
  void sendGroupCallJoin(GroupCallJoinPayload payload) =>
      _record(ChatEvents.groupCallJoin, payload);

  @override
  void sendGroupCallLeave(GroupCallLeavePayload payload) =>
      _record(ChatEvents.groupCallLeave, payload);

  @override
  void sendGroupCallOffer(GroupCallOfferPayload payload) =>
      _record(ChatEvents.groupCallOffer, payload);

  @override
  void sendGroupCallAnswer(GroupCallAnswerPayload payload) =>
      _record(ChatEvents.groupCallAnswer, payload);

  @override
  void sendGroupCallIce(GroupCallIcePayload payload) =>
      _record(ChatEvents.groupCallIce, payload);

  @override
  void sendGroupCallSfuToken(GroupCallSfuTokenPayload payload) =>
      _record(ChatEvents.groupCallSfuToken, payload);

  @override
  void sendCallChat(CallChatPayload payload) =>
      _record(ChatEvents.callChat, payload);

  @override
  void sendGroupCallChat(GroupCallChatPayload payload) =>
      _record(ChatEvents.groupCallChat, payload);

  @override
  void sendCallHand(CallHandPayload payload) =>
      _record(ChatEvents.callHand, payload);

  @override
  void sendGroupCallHand(GroupCallHandPayload payload) =>
      _record(ChatEvents.groupCallHand, payload);

  @override
  void sendGroupCallKey(GroupCallKeyPayload payload) =>
      _record(ChatEvents.groupCallKey, payload);

  // ── Inbound ────────────────────────────────────────────────────────────

  @override
  Unsubscribe onUserJoined(void Function(UserInfo user) handler) {
    return _register(ChatEvents.userJoined, (payload) => handler(payload! as UserInfo));
  }

  @override
  Unsubscribe onUserLeft(void Function(UserLeftPayload payload) handler) {
    return _register(ChatEvents.userLeft, (data) => handler(data! as UserLeftPayload));
  }

  @override
  Unsubscribe onActiveUsers(void Function(List<UserInfo> users) handler) {
    return _register(ChatEvents.activeUsers, (payload) {
      handler(payload! as List<UserInfo>);
    });
  }

  @override
  Unsubscribe onActiveGroups(void Function(List<GroupInfo> groups) handler) {
    return _register(ChatEvents.activeGroups, (payload) {
      handler(payload! as List<GroupInfo>);
    });
  }

  @override
  Unsubscribe onPrivateMessage(void Function(PrivateMessage message) handler) {
    return _register(ChatEvents.privateMessage, (payload) {
      handler(payload! as PrivateMessage);
    });
  }

  @override
  Unsubscribe onE2eePublicKey(void Function(E2eePublicKeyRelay relay) handler) {
    return _register(ChatEvents.e2eePublicKey, (payload) {
      handler(payload! as E2eePublicKeyRelay);
    });
  }

  @override
  Unsubscribe onE2eeMlkemCt(void Function(E2eeMlkemCtRelay relay) handler) {
    return _register(ChatEvents.e2eeMlkemCt, (payload) {
      handler(payload! as E2eeMlkemCtRelay);
    });
  }

  @override
  Unsubscribe onDeliveryFailed(void Function(DeliveryFailedPayload payload) handler) {
    return _register(ChatEvents.deliveryFailed, (data) {
      handler(data! as DeliveryFailedPayload);
    });
  }

  @override
  Unsubscribe onMessageRejected(void Function(MessageRejectedPayload payload) handler) {
    return _register(ChatEvents.messageRejected, (data) {
      handler(data! as MessageRejectedPayload);
    });
  }

  @override
  Unsubscribe onError(void Function(ErrorPayload payload) handler) {
    return _register(ChatEvents.error, (data) => handler(data! as ErrorPayload));
  }

  @override
  Unsubscribe onRegisterSuccess(void Function(AuthResult result) handler) {
    return _register(ChatEvents.registerSuccess, (payload) {
      handler(payload! as AuthResult);
    });
  }

  @override
  Unsubscribe onRegisterError(void Function(AuthResult result) handler) {
    return _register(ChatEvents.registerError, (payload) {
      handler(payload! as AuthResult);
    });
  }

  @override
  Unsubscribe onLoginSuccess(void Function(AuthResult result) handler) {
    return _register(ChatEvents.loginSuccess, (payload) {
      handler(payload! as AuthResult);
    });
  }

  @override
  Unsubscribe onLoginError(void Function(AuthResult result) handler) {
    return _register(ChatEvents.loginError, (payload) {
      handler(payload! as AuthResult);
    });
  }

  @override
  Unsubscribe onGroupCreated(void Function(GroupInfo group) handler) {
    return _register(ChatEvents.groupCreated, (payload) {
      handler(payload! as GroupInfo);
    });
  }

  @override
  Unsubscribe onGroupCreatedError(void Function(GroupErrorPayload payload) handler) {
    return _register(ChatEvents.groupCreatedError, (data) {
      handler(data! as GroupErrorPayload);
    });
  }

  @override
  Unsubscribe onGroupMessage(void Function(GroupMessage message) handler) {
    return _register(ChatEvents.groupMessage, (payload) {
      handler(payload! as GroupMessage);
    });
  }

  @override
  Unsubscribe onGroupMessageDeliveryFailed(void Function(GroupErrorPayload payload) handler) {
    return _register(ChatEvents.groupMessageDeliveryFailed, (data) {
      handler(data! as GroupErrorPayload);
    });
  }

  @override
  Unsubscribe onUsersDirectory(void Function(List<String> usernames) handler) {
    return _register(ChatEvents.usersDirectory, (payload) {
      handler(payload! as List<String>);
    });
  }

  @override
  Unsubscribe onGroupMemberRemoved(void Function(GroupMemberRemovedPayload payload) handler) {
    return _register(ChatEvents.groupMemberRemoved, (data) {
      handler(data! as GroupMemberRemovedPayload);
    });
  }

  @override
  Unsubscribe onGroupKickTally(void Function(KickTally tally) handler) {
    return _register(ChatEvents.groupKickTally, (data) {
      handler(data! as KickTally);
    });
  }

  @override
  Unsubscribe onMediaToken(void Function(MediaTokenPayload payload) handler) {
    return _register(ChatEvents.mediaToken, (data) {
      handler(data! as MediaTokenPayload);
    });
  }

  @override
  Unsubscribe onTypingChanged(void Function(TypingChangedPayload payload) handler) {
    return _register(ChatEvents.typingChanged, (data) {
      handler(data! as TypingChangedPayload);
    });
  }

  @override
  Unsubscribe onReceiptRead(void Function(ReceiptReadRelay payload) handler) {
    return _register(ChatEvents.receiptReadIn, (data) {
      handler(data! as ReceiptReadRelay);
    });
  }

  @override
  Unsubscribe onMessageReacted(void Function(MessageReactedPayload payload) handler) {
    return _register(ChatEvents.messageReacted, (data) {
      handler(data! as MessageReactedPayload);
    });
  }

  @override
  Unsubscribe onMessageEdited(void Function(MessageEditedPayload payload) handler) {
    return _register(ChatEvents.messageEdited, (data) {
      handler(data! as MessageEditedPayload);
    });
  }

  @override
  Unsubscribe onMessageDeleted(void Function(MessageDeletedPayload payload) handler) {
    return _register(ChatEvents.messageDeleted, (data) {
      handler(data! as MessageDeletedPayload);
    });
  }

  @override
  Unsubscribe onProfileUpdated(void Function(ProfileUpdatedPayload payload) handler) {
    return _register(ChatEvents.profileUpdated, (data) {
      handler(data! as ProfileUpdatedPayload);
    });
  }

  @override
  Unsubscribe onPollVoted(void Function(PollVotedPayload payload) handler) {
    return _register(ChatEvents.pollVoted, (data) {
      handler(data! as PollVotedPayload);
    });
  }

  @override
  Unsubscribe onPollClosed(void Function(PollClosedPayload payload) handler) {
    return _register(ChatEvents.pollClosed, (data) {
      handler(data! as PollClosedPayload);
    });
  }

  @override
  Unsubscribe onGroupInviteCreated(
    void Function(GroupInviteCreatedPayload payload) handler,
  ) {
    return _register(ChatEvents.groupInviteCreated, (data) {
      handler(data! as GroupInviteCreatedPayload);
    });
  }

  @override
  Unsubscribe onGroupInviteListResult(
    void Function(GroupInviteListResultPayload payload) handler,
  ) {
    return _register(ChatEvents.groupInviteListResult, (data) {
      handler(data! as GroupInviteListResultPayload);
    });
  }

  @override
  Unsubscribe onGroupJoined(void Function(GroupJoinResultPayload payload) handler) {
    return _register(ChatEvents.groupJoined, (data) {
      handler(data! as GroupJoinResultPayload);
    });
  }

  @override
  Unsubscribe onGroupJoinError(void Function(GroupJoinErrorPayload payload) handler) {
    return _register(ChatEvents.groupJoinError, (data) {
      handler(data! as GroupJoinErrorPayload);
    });
  }

  @override
  Unsubscribe onGroupJoinRequested(
    void Function(GroupJoinRequestedPayload payload) handler,
  ) {
    return _register(ChatEvents.groupJoinRequested, (data) {
      handler(data! as GroupJoinRequestedPayload);
    });
  }

  @override
  Unsubscribe onGroupJoinRequestsResult(
    void Function(GroupJoinRequestsResultPayload payload) handler,
  ) {
    return _register(ChatEvents.groupJoinRequestsResult, (data) {
      handler(data! as GroupJoinRequestsResultPayload);
    });
  }

  @override
  Unsubscribe onGroupJoinDecided(
    void Function(GroupJoinDecidedPayload payload) handler,
  ) {
    return _register(ChatEvents.groupJoinDecided, (data) {
      handler(data! as GroupJoinDecidedPayload);
    });
  }

  @override
  Unsubscribe onReportAcked(void Function() handler) {
    return _register(ChatEvents.reportAcked, (_) => handler());
  }

  @override
  Unsubscribe onGroupUpdated(void Function(GroupUpdatedPayload payload) handler) {
    return _register(ChatEvents.groupUpdated, (data) {
      handler(data! as GroupUpdatedPayload);
    });
  }

  @override
  Unsubscribe onGroupSelfDestructChanged(
    void Function(GroupSelfDestructChangedPayload payload) handler,
  ) {
    return _register(ChatEvents.groupSelfDestructChanged, (data) {
      handler(data! as GroupSelfDestructChangedPayload);
    });
  }

  @override
  Unsubscribe onGroupDeleted(void Function(GroupDeletedPayload payload) handler) {
    return _register(ChatEvents.groupDeleted, (data) {
      handler(data! as GroupDeletedPayload);
    });
  }

  @override
  Unsubscribe onGroupHistoryResult(
    void Function(GroupHistoryResultPayload payload) handler,
  ) {
    return _register(ChatEvents.groupHistoryResult, (data) {
      handler(data! as GroupHistoryResultPayload);
    });
  }

  @override
  Unsubscribe onMessagePinned(void Function(MessagePinnedPayload payload) handler) {
    return _register(ChatEvents.messagePinned, (data) {
      handler(data! as MessagePinnedPayload);
    });
  }

  @override
  Unsubscribe onPresenceUpdate(void Function(PresenceUpdatePayload payload) handler) {
    return _register(ChatEvents.presenceUpdate, (data) {
      handler(data! as PresenceUpdatePayload);
    });
  }

  @override
  Unsubscribe onDisappearingChanged(void Function(DisappearingChangedPayload payload) handler) {
    return _register(ChatEvents.disappearingChanged, (data) {
      handler(data! as DisappearingChangedPayload);
    });
  }

  @override
  Unsubscribe onNotice(void Function(NoticePayload payload) handler) {
    return _register(ChatEvents.notice, (data) {
      handler(data! as NoticePayload);
    });
  }

  @override
  Unsubscribe onCallOffer(void Function(CallOfferRelay relay) handler) {
    return _register(ChatEvents.callOffer, (data) {
      handler(data! as CallOfferRelay);
    });
  }

  @override
  Unsubscribe onCallAnswer(void Function(CallAnswerRelay relay) handler) {
    return _register(ChatEvents.callAnswer, (data) {
      handler(data! as CallAnswerRelay);
    });
  }

  @override
  Unsubscribe onCallIce(void Function(CallIceRelay relay) handler) {
    return _register(ChatEvents.callIce, (data) {
      handler(data! as CallIceRelay);
    });
  }

  @override
  Unsubscribe onCallEnd(void Function(CallEndRelay relay) handler) {
    return _register(ChatEvents.callEnd, (data) {
      handler(data! as CallEndRelay);
    });
  }

  @override
  Unsubscribe onCallReject(void Function(CallEndRelay relay) handler) {
    return _register(ChatEvents.callReject, (data) {
      handler(data! as CallEndRelay);
    });
  }

  @override
  Unsubscribe onGroupCallRoster(
    void Function(GroupCallRosterPayload payload) handler,
  ) {
    return _register(ChatEvents.groupCallRoster, (data) {
      handler(data! as GroupCallRosterPayload);
    });
  }

  @override
  Unsubscribe onGroupCallJoined(
    void Function(GroupCallJoinedPayload payload) handler,
  ) {
    return _register(ChatEvents.groupCallJoined, (data) {
      handler(data! as GroupCallJoinedPayload);
    });
  }

  @override
  Unsubscribe onGroupCallLeft(
    void Function(GroupCallLeftPayload payload) handler,
  ) {
    return _register(ChatEvents.groupCallLeft, (data) {
      handler(data! as GroupCallLeftPayload);
    });
  }

  @override
  Unsubscribe onGroupCallOffer(void Function(GroupCallOfferRelay relay) handler) {
    return _register(ChatEvents.groupCallOffer, (data) {
      handler(data! as GroupCallOfferRelay);
    });
  }

  @override
  Unsubscribe onGroupCallAnswer(
    void Function(GroupCallAnswerRelay relay) handler,
  ) {
    return _register(ChatEvents.groupCallAnswer, (data) {
      handler(data! as GroupCallAnswerRelay);
    });
  }

  @override
  Unsubscribe onGroupCallIce(void Function(GroupCallIceRelay relay) handler) {
    return _register(ChatEvents.groupCallIce, (data) {
      handler(data! as GroupCallIceRelay);
    });
  }

  @override
  Unsubscribe onGroupCallSfuCredentials(
    void Function(SfuCredentialsPayload payload) handler,
  ) {
    return _register(ChatEvents.groupCallSfuCredentials, (data) {
      handler(data! as SfuCredentialsPayload);
    });
  }

  @override
  Unsubscribe onCallChat(void Function(CallChatRelay relay) handler) {
    return _register(ChatEvents.callChat, (data) {
      handler(data! as CallChatRelay);
    });
  }

  @override
  Unsubscribe onGroupCallChat(void Function(GroupCallChatRelay relay) handler) {
    return _register(ChatEvents.groupCallChat, (data) {
      handler(data! as GroupCallChatRelay);
    });
  }

  @override
  Unsubscribe onCallHand(void Function(CallHandRelay relay) handler) {
    return _register(ChatEvents.callHand, (data) {
      handler(data! as CallHandRelay);
    });
  }

  @override
  Unsubscribe onGroupCallHand(void Function(GroupCallHandRelay relay) handler) {
    return _register(ChatEvents.groupCallHand, (data) {
      handler(data! as GroupCallHandRelay);
    });
  }

  @override
  Unsubscribe onGroupCallKey(void Function(GroupCallKeyRelay relay) handler) {
    return _register(ChatEvents.groupCallKey, (data) {
      handler(data! as GroupCallKeyRelay);
    });
  }

  @override
  Unsubscribe onGroupCallHandState(
    void Function(GroupCallHandStatePayload payload) handler,
  ) {
    return _register(ChatEvents.groupCallHandState, (data) {
      handler(data! as GroupCallHandStatePayload);
    });
  }


  // ── Item 14: devices, pairing, linked login, push ──────────────────────

  @override
  void sendDeviceList() => _record(ChatEvents.deviceList, null);

  @override
  void sendDeviceRevoke(DeviceRevokePayload payload) =>
      _record(ChatEvents.deviceRevoke, payload);

  @override
  void sendDevicePairCreate(DevicePairCreatePayload payload) =>
      _record(ChatEvents.devicePairCreate, payload);

  @override
  void sendDevicePairAccept(DevicePairAcceptPayload payload) =>
      _record(ChatEvents.devicePairAccept, payload);

  @override
  void sendDevicePairApprove(DevicePairApprovePayload payload) =>
      _record(ChatEvents.devicePairApprove, payload);

  @override
  void sendDevicePairDeny(PairingIdPayload payload) =>
      _record(ChatEvents.devicePairDeny, payload);

  @override
  void sendDevicePairStatus(PairingIdPayload payload) =>
      _record(ChatEvents.devicePairStatus, payload);

  @override
  void sendDeviceLogin(DeviceLoginPayload payload) =>
      _record(ChatEvents.deviceLogin, payload);

  @override
  void sendPushRegister(PushRegisterPayload payload) =>
      _record(ChatEvents.pushRegister, payload);

  @override
  void sendPushSet(PushSetPayload payload) =>
      _record(ChatEvents.pushSet, payload);

  @override
  void sendAuthLogout() => _record(ChatEvents.authLogout, const <String, dynamic>{});

  @override
  Unsubscribe onDeviceListResult(
    void Function(DeviceListResultPayload payload) handler,
  ) {
    return _register(ChatEvents.deviceListResult, (data) {
      handler(data! as DeviceListResultPayload);
    });
  }

  @override
  Unsubscribe onDeviceRevoked(void Function(DeviceRevokePayload payload) handler) {
    return _register(ChatEvents.deviceRevoked, (data) {
      handler(data! as DeviceRevokePayload);
    });
  }

  @override
  Unsubscribe onDevicePairCreated(
    void Function(DevicePairCreatedPayload payload) handler,
  ) {
    return _register(ChatEvents.devicePairCreated, (data) {
      handler(data! as DevicePairCreatedPayload);
    });
  }

  @override
  Unsubscribe onDevicePairAccepted(
    void Function(DevicePairAcceptedPayload payload) handler,
  ) {
    return _register(ChatEvents.devicePairAccepted, (data) {
      handler(data! as DevicePairAcceptedPayload);
    });
  }

  @override
  Unsubscribe onDevicePairRequest(
    void Function(DevicePairRequestPayload payload) handler,
  ) {
    return _register(ChatEvents.devicePairRequest, (data) {
      handler(data! as DevicePairRequestPayload);
    });
  }

  @override
  Unsubscribe onDevicePairApproved(void Function(PairingIdPayload payload) handler) {
    return _register(ChatEvents.devicePairApproved, (data) {
      handler(data! as PairingIdPayload);
    });
  }

  @override
  Unsubscribe onDevicePairDenied(void Function(PairingIdPayload payload) handler) {
    return _register(ChatEvents.devicePairDenied, (data) {
      handler(data! as PairingIdPayload);
    });
  }

  @override
  Unsubscribe onDevicePairStatusResult(
    void Function(DevicePairStatusResultPayload payload) handler,
  ) {
    return _register(ChatEvents.devicePairStatusResult, (data) {
      handler(data! as DevicePairStatusResultPayload);
    });
  }

  @override
  Unsubscribe onDeviceLoginSuccess(
    void Function(DeviceLoginSuccessPayload payload) handler,
  ) {
    return _register(ChatEvents.deviceLoginSuccess, (data) {
      handler(data! as DeviceLoginSuccessPayload);
    });
  }

  @override
  Unsubscribe onDeviceLoginError(
    void Function(DeviceLoginErrorPayload payload) handler,
  ) {
    return _register(ChatEvents.deviceLoginError, (data) {
      handler(data! as DeviceLoginErrorPayload);
    });
  }

  @override
  Unsubscribe onPushResult(void Function(PushResultPayload payload) handler) {
    return _register(ChatEvents.pushResult, (data) {
      handler(data! as PushResultPayload);
    });
  }

  // ── Connection lifecycle listeners ─────────────────────────────────────

  @override
  Unsubscribe onConnect(void Function() handler) {
    return _register(ChatEvents.connect, (_) => handler());
  }

  @override
  Unsubscribe onDisconnect(void Function() handler) {
    return _register(ChatEvents.disconnect, (_) => handler());
  }

  @override
  Unsubscribe onConnectError(void Function() handler) {
    return _register(ChatEvents.connectError, (_) => handler());
  }

  @override
  Unsubscribe onReconnectAttempt(void Function() handler) {
    return _register(ChatEvents.reconnectAttempt, (_) => handler());
  }
}

// ── Media transport fake ─────────────────────────────────────────────────

/// In-memory [MediaClient] that records every call and serves canned
/// results, so the controller's upload/fetch pipeline runs without a
/// backend.
class FakeMediaClient implements MediaClient {
  /// Every `upload` call, in order.
  final List<({String fileId, Uint8List ciphertext, String token, String? room})> uploads =
      <({String fileId, Uint8List ciphertext, String token, String? room})>[];

  /// Every `putPart` call, in order (item 11.1).
  final List<({
    String fileId,
    int index,
    Uint8List part,
    String? room,
    Map<String, String> planHeaders,
  })>
      parts = <({
        String fileId,
        int index,
        Uint8List part,
        String? room,
        Map<String, String> planHeaders,
      })>[];

  /// Every `commit` call, in order (item 11.1).
  final List<({String fileId, String? room})> commits =
      <({String fileId, String? room})>[];

  /// Served by `fetchParts` when non-null (the landed part indices).
  List<int>? partsLanded;

  /// Served by `putPart`: `'stored'` (default) or `'network'`.
  String putPartResult = 'stored';

  /// One-shot overrides popped before [putPartResult] — lets a test script
  /// "fail the first part, then succeed" without racing the controller.
  final List<String> putPartQueue = <String>[];

  /// Served by `commit`: `'ok'` (default), `'incomplete'` or `'network'`.
  String commitResult = 'ok';

  /// Every `download` call, in order.
  final List<({String fileId, String token})> downloads =
      <({String fileId, String token})>[];

  /// Every `uploadAvatar` call, in order (item 10.1).
  final List<({String fileId, Uint8List ciphertext, String token})> avatarUploads =
      <({String fileId, Uint8List ciphertext, String token})>[];

  /// Every `downloadAvatar` call, in order (item 10.1).
  final List<({String fileId, String token})> avatarDownloads =
      <({String fileId, String token})>[];

  /// Returned by `upload` when [uploadError] is null.
  bool uploadOk = true;

  /// When set, `upload` throws it instead of returning [uploadOk].
  MediaUploadException? uploadError;

  /// Served by every `download`; swap it between calls to script a flow.
  MediaFetchResult downloadResult = const MediaFetchResult.error();

  @override
  Future<bool> upload({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
    String? room,
  }) async {
    uploads.add((fileId: fileId, ciphertext: ciphertext, token: token, room: room));
    final error = uploadError;
    if (error != null) throw error;
    return uploadOk;
  }

  @override
  Future<String> putPart({
    required String fileId,
    required int index,
    required Uint8List part,
    required String token,
    required Map<String, String> planHeaders,
    String? room,
  }) async {
    parts.add((
      fileId: fileId,
      index: index,
      part: part,
      room: room,
      planHeaders: planHeaders,
    ));
    final error = uploadError;
    if (error != null) throw error;
    if (putPartQueue.isNotEmpty) return putPartQueue.removeAt(0);
    return putPartResult;
  }

  @override
  Future<List<int>?> fetchParts({required String fileId, required String token}) async {
    return partsLanded;
  }

  @override
  Future<String> commit({required String fileId, required String token, String? room}) async {
    commits.add((fileId: fileId, room: room));
    final error = uploadError;
    if (error != null) throw error;
    return commitResult;
  }

  @override
  Future<MediaFetchResult> download({
    required String fileId,
    required String token,
  }) async {
    downloads.add((fileId: fileId, token: token));
    return downloadResult;
  }

  @override
  Future<bool> uploadAvatar({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
  }) async {
    avatarUploads.add((fileId: fileId, ciphertext: ciphertext, token: token));
    final error = uploadError;
    if (error != null) throw error;
    return uploadOk;
  }

  @override
  Future<MediaFetchResult> downloadAvatar({
    required String fileId,
    required String token,
  }) async {
    avatarDownloads.add((fileId: fileId, token: token));
    return downloadResult;
  }
}

// ── Test fixtures ────────────────────────────────────────────────────────

const UserInfo meInfo = UserInfo(
  userId: 'u-me',
  username: 'me',
  socketId: 's-me',
  joinedAt: 1,
);

const UserInfo aliceInfo = UserInfo(
  userId: 'u-alice',
  username: 'alice',
  socketId: 's-alice',
  joinedAt: 2,
);

const UserInfo bobInfo = UserInfo(
  userId: 'u-bob',
  username: 'bob',
  socketId: 's-bob',
  joinedAt: 3,
);

const UserInfo novaInfo = UserInfo(
  userId: 'u-nova',
  username: 'nova',
  socketId: 's-nova',
  joinedAt: 5,
);

GroupInfo groupInfo({
  String id = 'g-team',
  String name = 'Team',
  List<String> members = const <String>['alice', 'bob', 'me'],
}) {
  return GroupInfo(
    groupId: id,
    name: name,
    members: [
      for (final username in members)
        GroupMember(
          userId: 'u-$username',
          username: username,
          isAdmin: username == 'alice',
        ),
    ],
    createdBy: 'alice',
    createdAt: 1000,
  );
}

/// Controller wired to [fake] with short timeouts so widget tests stay fast.
///
/// Pass [callTransportFactory] to drive the 1:1 call flow without a WebRTC
/// platform channel.
// Controllers read device-local prefs (privacy mode, peer keys) at
// construction; widget tests run in a fake-async zone where the real
// plugin channel never replies, so the in-memory store must back them.
// Installed once per test file: resetting on every construction would
// wipe values a test just persisted (e.g. the saved server address).
// Tests that need a fresh store call setMockInitialValues themselves.
var _prefsBacked = false;

ChatController makeController(
  FakeSocketService fake, {
  CallTransport Function()? callTransportFactory,
  SfuTransport Function()? sfuTransportFactory,
  AudioSettings? audioSettings,
}) {
  if (!_prefsBacked) {
    _prefsBacked = true;
    SharedPreferences.setMockInitialValues(<String, Object>{});
  }
  return ChatController(
    socket: fake,
    e2ee: E2eeSession(),
    errorClearDelay: const Duration(days: 1),
    sharedKeyTimeoutMs: 50,
    callTransportFactory: callTransportFactory,
    sfuTransportFactory: sfuTransportFactory,
    audioSettings: audioSettings,
  );
}

/// Pumps the full app around [controller].
Future<void> pumpApp(WidgetTester tester, ChatController controller) async {
  await tester.pumpWidget(ScatteredKeyholeApp(controller: controller));
  await tester.pump();
}

/// Phone-sized logical screen (390×844).
void usePhoneSize(WidgetTester tester) {
  tester.view.physicalSize = const Size(390 * 3, 844 * 3);
  tester.view.devicePixelRatio = 3.0;
  addTearDown(tester.view.reset);
}

/// Tablet-sized logical screen (1000×700) — above the wide breakpoint.
void useWideSize(WidgetTester tester) {
  tester.view.physicalSize = const Size(1000 * 3, 700 * 3);
  tester.view.devicePixelRatio = 3.0;
  addTearDown(tester.view.reset);
}

/// Signs the controller in without touching the forms.
void signIn(FakeSocketService fake, {String username = 'me', String userId = 'u-me'}) {
  fake.fire(
    ChatEvents.loginSuccess,
    AuthSuccess(kind: 'login_success', userId: userId, username: username),
  );
}

/// Publishes the roster (and the directory snapshot that backs the
/// group-create picker).
void setUsers(FakeSocketService fake, List<UserInfo> users) {
  fake.fire(ChatEvents.activeUsers, users);
  fake.fire(ChatEvents.usersDirectory, <String>[
    for (final user in users) user.username,
  ]);
}

void setGroups(FakeSocketService fake, List<GroupInfo> groups) {
  fake.fire(ChatEvents.activeGroups, groups);
}

/// Delivers an inbound private message; without a shared key the controller
/// keeps it as an `[Encrypted]` placeholder.
void receivePrivate(
  FakeSocketService fake, {
  required String from,
  required String fromUserId,
  required String toUsername,
  required int timestamp,
  String ciphertext = 'cipher',
  String iv = 'iv',
}) {
  fake.fire(
    ChatEvents.privateMessage,
    PrivateMessage(
      from: fromUserId,
      fromUsername: from,
      to: 'u-$toUsername',
      toUsername: toUsername,
      ciphertext: ciphertext,
      iv: iv,
      timestamp: timestamp,
    ),
  );
}

/// Delivers an inbound group message addressed to us.
void receiveGroupMessage(
  FakeSocketService fake, {
  required String groupId,
  required String from,
  required String fromUserId,
  required String toUsername,
  required int timestamp,
}) {
  fake.fire(
    ChatEvents.groupMessage,
    GroupMessage(
      groupId: groupId,
      from: fromUserId,
      fromUsername: from,
      ciphertexts: [
        GroupCiphertext(to: toUsername, ciphertext: 'cipher', iv: 'iv'),
      ],
      timestamp: timestamp,
    ),
  );
}
