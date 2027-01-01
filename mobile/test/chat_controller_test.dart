// Tests for ChatController: message/user upsert semantics, friendly error
// mapping, E2EE send-flow wiring (with real E2eeSession instances), and
// reconnect re-authentication.
//
// The controller is exercised through a fake SocketService, so no server or
// real socket connection is needed; E2EE crypto runs for real.

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';
import 'package:scattered_keyhole/src/crypto/media_crypto.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/net/media_client.dart';
import 'package:scattered_keyhole/src/net/socket_service.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/utils/avatar.dart';
import 'package:scattered_keyhole/src/utils/envelope.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart' show FakeMediaClient, groupInfo;

/// In-memory [SocketService] that records emits and lets tests fire inbound
/// events directly at the registered listeners.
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
  int countOf(String event) {
    var count = 0;
    for (final (name, _) in emitted) {
      if (name == event) count++;
    }
    return count;
  }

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
  }

  @override
  void disconnect() {
    disconnectCalled = true;
    isConnected = false;
    _record(ChatEvents.disconnect, null);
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

// ── Test helpers ──────────────────────────────────────────────────────────

Future<void> waitFor(
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 5),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for condition');
    }
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

const UserInfo aliceInfo = UserInfo(
  userId: 'u-alice',
  username: 'alice',
  socketId: 's-alice',
  joinedAt: 1,
);

const UserInfo bobInfo = UserInfo(
  userId: 'u-bob',
  username: 'bob',
  socketId: 's-bob',
  joinedAt: 2,
);

/// Minimal valid ISO-BMFF fixture (`ftyp` + `free`) that survives the
/// mandatory metadata scrub (item 11.2); fake bytes are rejected now.
Uint8List _tinyMp4() => Uint8List.fromList(const <int>[
  0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
  0, 0, 0, 12, 0x66, 0x72, 0x65, 0x65, 1, 2, 3, 4,
]);

void main() {
  late FakeSocketService fake;
  late FakeMediaClient media;
  late ChatController controller;

  setUp(() {
    // Fresh prefs per test: peer-key and privacy-mode persistence write to
    // the mock store, which must never leak into the next test.
    SharedPreferences.setMockInitialValues(<String, Object>{});
    fake = FakeSocketService();
    media = FakeMediaClient();
    controller = ChatController(
      socket: fake,
      e2ee: E2eeSession(),
      mediaClient: media,
      // Keep errors on screen for the whole test; dispose() cancels the timer.
      errorClearDelay: const Duration(days: 1),
      sharedKeyTimeoutMs: 100,
    );
  });

  tearDown(() {
    controller.dispose();
  });

  /// Logs the controller in as [username] without going through the socket.
  void signInAs(String userId, String username) {
    fake.fire(
      ChatEvents.loginSuccess,
      AuthSuccess(kind: 'login_success', userId: userId, username: username),
    );
  }

  /// Establishes a real shared key between the controller and [peer] session
  /// in both directions, as the key exchange would over the wire.
  Future<void> establishKeyWith(E2eeSession peer, String peerUsername) async {
    final peerPublicKey = await peer.getPublicKey();
    fake.fire(
      ChatEvents.e2eePublicKey,
      E2eePublicKeyRelay(
        from: 'u-$peerUsername',
        fromUsername: peerUsername,
        publicKey: peerPublicKey,
      ),
    );
    await waitFor(() => controller.e2ee.hasSharedKey(peerUsername));
    final myPublicKey = await controller.e2ee.getPublicKey();
    await peer.deriveSharedSecret('alice', myPublicKey);
  }

  group('connection status and lifecycle', () {
    test('constructor connects the socket', () {
      expect(fake.connectCalled, isTrue);
      expect(controller.connectionStatus, ConnectionStatus.connecting);
    });

    test('status follows connect/disconnect/reconnect events', () {
      fake.fire(ChatEvents.connect);
      expect(controller.connectionStatus, ConnectionStatus.connected);
      fake.fire(ChatEvents.disconnect);
      expect(controller.connectionStatus, ConnectionStatus.disconnected);
      fake.fire(ChatEvents.reconnectAttempt);
      expect(controller.connectionStatus, ConnectionStatus.connecting);
      fake.fire(ChatEvents.connectError);
      expect(controller.connectionStatus, ConnectionStatus.disconnected);
    });
  });

  group('private message storage', () {
    test('re-delivered wire messages are deduped by identity', () {
      signInAs('u-alice', 'alice');
      const wire = PrivateMessage(
        from: 'u-bob',
        fromUsername: 'bob',
        to: 'u-alice',
        toUsername: 'alice',
        ciphertext: 'c1',
        iv: 'iv1',
        timestamp: 1000,
      );
      fake.fire(ChatEvents.privateMessage, wire);
      fake.fire(ChatEvents.privateMessage, wire);
      expect(controller.messagesForPeer('bob'), hasLength(1));
      expect(controller.conversationPeers, <String>['bob']);

      const other = PrivateMessage(
        from: 'u-bob',
        fromUsername: 'bob',
        to: 'u-alice',
        toUsername: 'alice',
        ciphertext: 'c2',
        iv: 'iv2',
        timestamp: 1001,
      );
      fake.fire(ChatEvents.privateMessage, other);
      expect(controller.messagesForPeer('bob'), hasLength(2));
    });

    test('own echoed messages are attributed to the recipient peer', () {
      signInAs('u-alice', 'alice');
      const echo = PrivateMessage(
        from: 'u-alice',
        fromUsername: 'alice',
        to: 'u-bob',
        toUsername: 'bob',
        ciphertext: 'c',
        iv: 'i',
        timestamp: 5,
      );
      fake.fire(ChatEvents.privateMessage, echo);
      final message = controller.messagesForPeer('bob').single;
      expect(message.isOwn, isTrue);
      expect(message.peerUsername, 'bob');
      expect(message.decryptionFailed, isTrue);
    });

    test('ciphertext waits for the shared key, then decrypts in place', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      final bobPublicKey = await bob.getPublicKey();
      final alicePublicKey = await controller.e2ee.getPublicKey();
      await bob.deriveSharedSecret('alice', alicePublicKey);
      final encrypted = await bob.encrypt('alice', 'late arrival');

      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-alice',
          toUsername: 'alice',
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          timestamp: 42,
        ),
      );
      expect(controller.messagesForPeer('bob').single.plaintext, '[Encrypted]');
      expect(controller.messagesForPeer('bob').single.decryptionFailed, isTrue);

      fake.fire(
        ChatEvents.e2eePublicKey,
        E2eePublicKeyRelay(
          from: 'u-bob',
          fromUsername: 'bob',
          publicKey: bobPublicKey,
        ),
      );
      await waitFor(() => !controller.messagesForPeer('bob').single.decryptionFailed);
      expect(controller.messagesForPeer('bob').single.plaintext, 'late arrival');
      expect(controller.messagesForPeer('bob'), hasLength(1));
    });
  });

  group('group message storage', () {
    test('group messages are stored per group and deduped', () {
      signInAs('u-alice', 'alice');
      const wire = GroupMessage(
        groupId: 'g1',
        from: 'u-bob',
        fromUsername: 'bob',
        ciphertexts: <GroupCiphertext>[
          GroupCiphertext(to: 'alice', ciphertext: 'c', iv: 'i'),
        ],
        timestamp: 10,
      );
      fake.fire(ChatEvents.groupMessage, wire);
      fake.fire(ChatEvents.groupMessage, wire);
      expect(controller.groupMessagesFor('g1'), hasLength(1));
      final message = controller.groupMessagesFor('g1').single;
      expect(message.isOwn, isFalse);
      expect(message.decryptionFailed, isTrue);
      expect(message.plaintext, '[Encrypted]');
      expect(controller.groupConversationIds, <String>['g1']);
    });

    test('a group message without our ciphertext stays a placeholder', () {
      signInAs('u-alice', 'alice');
      const wire = GroupMessage(
        groupId: 'g2',
        from: 'u-bob',
        fromUsername: 'bob',
        ciphertexts: <GroupCiphertext>[
          GroupCiphertext(to: 'bob', ciphertext: 'c', iv: 'i'),
        ],
        timestamp: 11,
      );
      fake.fire(ChatEvents.groupMessage, wire);
      final message = controller.groupMessagesFor('g2').single;
      expect(message.plaintext, '[Encrypted]');
      expect(message.decryptionFailed, isTrue);
    });

    test('group ciphertext decrypts when the sender key arrives', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      final alicePublicKey = await controller.e2ee.getPublicKey();
      await bob.deriveSharedSecret('alice', alicePublicKey);
      final encrypted = await bob.encrypt('alice', 'group late');

      fake.fire(
        ChatEvents.groupMessage,
        GroupMessage(
          groupId: 'g1',
          from: 'u-bob',
          fromUsername: 'bob',
          ciphertexts: <GroupCiphertext>[
            GroupCiphertext(
              to: 'alice',
              ciphertext: encrypted.ciphertext,
              iv: encrypted.iv,
            ),
          ],
          timestamp: 3,
        ),
      );
      expect(controller.groupMessagesFor('g1').single.plaintext, '[Encrypted]');

      final bobPublicKey = await bob.getPublicKey();
      fake.fire(
        ChatEvents.e2eePublicKey,
        E2eePublicKeyRelay(
          from: 'u-bob',
          fromUsername: 'bob',
          publicKey: bobPublicKey,
        ),
      );
      await waitFor(() => controller.groupMessagesFor('g1').single.plaintext == 'group late');
      expect(controller.groupMessagesFor('g1').single.decryptionFailed, isFalse);
    });
  });

  group('user roster upsert', () {
    test('active_users replaces the roster; user:joined and user:left upsert', () {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.activeUsers, <UserInfo>[aliceInfo, bobInfo]);
      expect(controller.users, hasLength(2));

      const rejoined = UserInfo(
        userId: 'u-bob',
        username: 'bob',
        socketId: 's-bob-2',
        joinedAt: 20,
      );
      fake.fire(ChatEvents.userJoined, rejoined);
      expect(controller.users, hasLength(2));
      expect(controller.users.first, aliceInfo);
      expect(controller.users[1], rejoined);

      fake.fire(
        ChatEvents.userLeft,
        const UserLeftPayload(userId: 'u-bob', username: 'bob'),
      );
      expect(controller.users, <UserInfo>[aliceInfo]);
    });

    test('presence:update stamps lastActiveAt on the matching user', () {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.activeUsers, <UserInfo>[aliceInfo, bobInfo]);

      fake.fire(
        ChatEvents.presenceUpdate,
        const PresenceUpdatePayload(userId: 'u-bob', lastActiveAt: 999),
      );
      expect(controller.users[1].lastActiveAt, 999);
      // Untouched users keep their original value.
      expect(controller.users[0].lastActiveAt, isNull);

      // Unknown users are ignored, not added.
      fake.fire(
        ChatEvents.presenceUpdate,
        const PresenceUpdatePayload(userId: 'u-carol', lastActiveAt: 1000),
      );
      expect(controller.users, hasLength(2));
    });

    test('our own user:joined does not trigger a key exchange', () async {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.userJoined, aliceInfo);
      expect(fake.countOf(ChatEvents.e2eePublicKey), 0);
      expect(controller.me?.isGuest, isFalse);
    });

    test('peer user:joined forgets the stale key and re-sends ours', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      expect(controller.e2ee.hasSharedKey('bob'), isTrue);

      fake.fire(ChatEvents.userJoined, bobInfo);
      expect(controller.e2ee.hasSharedKey('bob'), isFalse);
      await waitFor(
        () => fake
            .payloadsOf(ChatEvents.e2eePublicKey)
            .whereType<E2eePublicKeyPayload>()
            .any((payload) => payload.to == 'bob'),
      );
      // Our own key is derived locally so group echoes decrypt.
      await waitFor(() => controller.e2ee.hasSharedKey('alice'));
    });
  });

  group('friendly error mapping', () {
    test('machine-readable reason codes map to friendly text', () {
      controller.login('alice', 'password123');
      expect(controller.isLoading, isTrue);

      fake.fire(
        ChatEvents.loginError,
        const AuthFailure(kind: 'login_error', reason: 'invalid_credentials'),
      );
      expect(controller.error, 'Incorrect username or password.');
      expect(controller.isLoading, isFalse);

      fake.fire(
        ChatEvents.registerError,
        const AuthFailure(kind: 'register_error', reason: 'username_taken'),
      );
      expect(controller.error, 'That username is already taken.');

      fake.fire(
        ChatEvents.loginError,
        const AuthFailure(kind: 'login_error', reason: 'pin_required'),
      );
      expect(controller.error, 'This account requires a PIN.');

      fake.fire(
        ChatEvents.loginError,
        const AuthFailure(kind: 'login_error', reason: 'rate_limited'),
      );
      expect(
        controller.error,
        'Too many attempts. Please wait a moment and try again.',
      );

      // Unknown reasons pass through untouched.
      fake.fire(
        ChatEvents.loginError,
        const AuthFailure(kind: 'login_error', reason: 'mystery_reason'),
      );
      expect(controller.error, 'mystery_reason');
    });

    test('delivery and rejection errors are friendly too', () {
      fake.fire(
        ChatEvents.deliveryFailed,
        const DeliveryFailedPayload(reason: 'user_not_found', to: 'bob'),
      );
      expect(controller.error, 'Message to bob failed: That user is not online.');

      fake.fire(
        ChatEvents.messageRejected,
        const MessageRejectedPayload(reason: 'Rate limit exceeded'),
      );
      expect(
        controller.error,
        'Too many attempts. Please wait a moment and try again.',
      );

      fake.fire(
        ChatEvents.error,
        const ErrorPayload(message: 'username taken'),
      );
      expect(controller.error, 'That username is already taken.');

      fake.fire(
        ChatEvents.groupCreatedError,
        const GroupErrorPayload(message: 'Group not found'),
      );
      expect(controller.error, 'That group no longer exists.');

      fake.fire(
        ChatEvents.groupMessageDeliveryFailed,
        const GroupErrorPayload(message: 'Not a group member'),
      );
      expect(controller.error, 'You are not a member of that group.');

      controller.clearError();
      expect(controller.error, isNull);
    });

    test('a generic error during pairing fails the devices flow too', () async {
      // Secondary flow is live: enterCode → accepted (waiting).
      await controller.devices.enterCode('ABCD2345', 'Mobile app');
      fake.fire(
        ChatEvents.devicePairAccepted,
        const DevicePairAcceptedPayload(pairingId: 'p1'),
      );
      expect(controller.devices.view.linking?.phase, 'waiting');

      fake.fire(
        ChatEvents.error,
        const ErrorPayload(message: 'Invalid or expired pairing code'),
      );
      expect(controller.error, isNotNull);
      expect(controller.devices.view.linking?.phase, 'error');
      expect(
        controller.devices.view.linking?.message,
        'Invalid or expired pairing code',
      );
    });
  });

  group('e2ee send flow', () {
    test('active_users publishes our public key to every user', () async {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.activeUsers, <UserInfo>[aliceInfo, bobInfo]);
      expect(controller.users, hasLength(2));

      await waitFor(() => fake.countOf(ChatEvents.e2eePublicKey) >= 2);
      final targets = fake
          .payloadsOf(ChatEvents.e2eePublicKey)
          .whereType<E2eePublicKeyPayload>()
          .map((payload) => payload.to)
          .toList()
        ..sort();
      expect(targets, <String>['alice', 'bob']);
    });

    test('sendMessage emits ciphertext the peer session can decrypt', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');

      final sent = await controller.sendMessage('bob', 'hello bob');
      expect(sent, isTrue);
      expect(controller.error, isNull);

      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      expect(payload.to, 'bob');
      // Spec C3: text sends are wrapped in the {t:'text', b} envelope, so the
      // peer decrypts to the envelope and unwraps the body from it.
      final decrypted = await bob.decrypt('alice', payload.ciphertext, payload.iv);
      final envelope = parseEnvelope(decrypted);
      expect(envelope.isText, isTrue);
      expect(envelope.text, 'hello bob');
      expect(envelope.reply, isNull);
    });

    test('sendMessage without a shared key fails with a friendly error', () async {
      signInAs('u-alice', 'alice');
      final sent = await controller.sendMessage('carol', 'anyone there?');
      expect(sent, isFalse);
      expect(controller.error, 'Secure session not ready. Please try again.');
      expect(fake.countOf(ChatEvents.messageSend), 0);
    });

    test('privacy mode stamps a 24h exp on timerless sends, off reverts', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      final target = ConversationTarget.dm('bob');
      expect(controller.timerSecondsFor(target), 0, reason: 'durable default');

      controller.setPrivacyOnly(true);
      expect(controller.privacyOnly, isTrue);
      expect(
          controller.timerSecondsFor(target), 86400,
          reason: 'unset conversations read as the 24h privacy default');

      expect(await controller.sendMessage('bob', 'quiet message'), isTrue);
      final on =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      final onEnvelope = parseEnvelope(
        await bob.decrypt('alice', on.ciphertext, on.iv),
      );
      final now = DateTime.now().millisecondsSinceEpoch;
      expect(onEnvelope.expiresAt, isNotNull);
      expect(onEnvelope.expiresAt!, greaterThanOrEqualTo(now + 86400 * 1000 - 10_000));
      expect(onEnvelope.expiresAt!, lessThanOrEqualTo(now + 86400 * 1000 + 10_000));

      // One toggle back: durable default, no exp stamped.
      controller.setPrivacyOnly(false);
      expect(controller.privacyOnly, isFalse);
      expect(controller.timerSecondsFor(target), 0);
      expect(await controller.sendMessage('bob', 'durable message'), isTrue);
      final off = fake.payloadsOf(ChatEvents.messageSend).last as EncryptedMessagePayload;
      final offEnvelope = parseEnvelope(
        await bob.decrypt('alice', off.ciphertext, off.iv),
      );
      expect(offEnvelope.expiresAt, isNull);
    });

    test('our own echoed message decrypts with the recipient key', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');

      expect(await controller.sendMessage('bob', 'echo test'), isTrue);
      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;

      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          from: 'u-alice',
          fromUsername: 'alice',
          to: 'u-bob',
          toUsername: 'bob',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          timestamp: 7,
        ),
      );
      await waitFor(() {
        final messages = controller.messagesForPeer('bob');
        return messages.isNotEmpty && messages.first.body == 'echo test';
      });
      final message = controller.messagesForPeer('bob').single;
      expect(message.isOwn, isTrue);
      expect(message.decryptionFailed, isFalse);
    });

    test('sendGroupMessage encrypts for self and members; echo decrypts', () async {
      signInAs('u-alice', 'alice');
      const group = GroupInfo(
        groupId: 'g1',
        name: 'Team',
        members: <GroupMember>[
          GroupMember(userId: 'u-alice', username: 'alice', isAdmin: true),
          GroupMember(userId: 'u-bob', username: 'bob', isAdmin: false),
        ],
        createdBy: 'u-alice',
        createdAt: 1,
      );
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[group]);

      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');

      final sent = await controller.sendGroupMessage('g1', 'hello team');
      expect(sent, isTrue);

      final payload =
          fake.payloadsOf(ChatEvents.groupMessageSend).single as GroupEncryptedPayload;
      expect(payload.ciphertexts.map((entry) => entry.to), containsAll(<String>[
        'alice',
        'bob',
      ]));
      // The self copy guarantees our echoed message decrypts locally.
      expect(controller.e2ee.hasSharedKey('alice'), isTrue);

      final bobCopy = payload.ciphertexts.firstWhere((entry) => entry.to == 'bob');
      final decrypted =
          parseEnvelope(await bob.decrypt('alice', bobCopy.ciphertext, bobCopy.iv));
      expect(decrypted.isText, isTrue);
      expect(decrypted.text, 'hello team');

      // The server echoes the sender's message back to us.
      fake.fire(
        ChatEvents.groupMessage,
        GroupMessage(
          groupId: 'g1',
          from: 'u-alice',
          fromUsername: 'alice',
          ciphertexts: payload.ciphertexts,
          timestamp: 99,
        ),
      );
      await waitFor(() {
        final messages = controller.groupMessagesFor('g1');
        return messages.isNotEmpty && messages.first.body == 'hello team';
      });
      final echo = controller.groupMessagesFor('g1').single;
      expect(echo.isOwn, isTrue);
      expect(echo.decryptionFailed, isFalse);
    });

    test('sendGroupMessage with no shared keys fails with a friendly error', () async {
      signInAs('u-alice', 'alice');
      // alice is not a member here, so no self ciphertext can be produced.
      const group = GroupInfo(
        groupId: 'g2',
        name: 'Others',
        members: <GroupMember>[
          GroupMember(userId: 'u-bob', username: 'bob', isAdmin: true),
        ],
        createdBy: 'u-bob',
        createdAt: 1,
      );
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[group]);

      final sent = await controller.sendGroupMessage('g2', 'hello?');
      expect(sent, isFalse);
      expect(controller.error, 'Secure session not ready. Please try again.');
      expect(fake.countOf(ChatEvents.groupMessageSend), 0);
    });
  });

  group('reconnect re-auth', () {
    test('reconnect re-emits user:login with stored credentials', () {
      controller.login('alice', 'password123', pin: '4321');
      expect(fake.payloadsOf(ChatEvents.userLogin), hasLength(1));
      signInAs('u-alice', 'alice');
      fake.emitted.clear();

      fake.fire(ChatEvents.disconnect);
      expect(controller.connectionStatus, ConnectionStatus.disconnected);
      fake.fire(ChatEvents.reconnectAttempt);
      expect(controller.connectionStatus, ConnectionStatus.connecting);
      fake.fire(ChatEvents.connect);
      expect(controller.connectionStatus, ConnectionStatus.connected);

      final payload = fake.payloadsOf(ChatEvents.userLogin).single as LoginPayload;
      expect(payload.username, 'alice');
      expect(payload.password, 'password123');
      expect(payload.pin, '4321');
    });

    test('reconnect re-emits user:join for a guest session', () {
      controller.joinAsGuest('guesty');
      expect(fake.payloadsOf(ChatEvents.userJoin), hasLength(1));
      fake.fire(
        ChatEvents.userJoined,
        const UserInfo(
          userId: 'u-guesty',
          username: 'guesty',
          socketId: 's1',
          joinedAt: 1,
        ),
      );
      expect(controller.me?.isGuest, isTrue);
      fake.emitted.clear();

      fake.fire(ChatEvents.disconnect);
      fake.fire(ChatEvents.connect);

      final payload = fake.payloadsOf(ChatEvents.userJoin).single as UserJoinPayload;
      expect(payload.username, 'guesty');

      // The pending guest flag was re-armed, so our re-join re-establishes me.
      fake.fire(
        ChatEvents.userJoined,
        const UserInfo(
          userId: 'u-guesty',
          username: 'guesty',
          socketId: 's2',
          joinedAt: 2,
        ),
      );
      expect(controller.me?.userId, 'u-guesty');
      expect(controller.me?.isGuest, isTrue);
    });

    test('connect without stored credentials does not re-authenticate', () {
      // Identity without credentials (e.g. state restored without a password)
      // must not trigger an auth emit.
      signInAs('u-alice', 'alice');
      fake.emitted.clear();
      fake.fire(ChatEvents.disconnect);
      fake.fire(ChatEvents.connect);
      expect(fake.emitted, isEmpty);
    });

    test('login before connect buffers nothing extra on the first connect', () {
      fake.isConnected = false;
      controller.login('alice', 'password123');
      expect(fake.connectCalled, isTrue);
      expect(fake.payloadsOf(ChatEvents.userLogin), hasLength(1));

      // First connect arrives with no established identity: no re-auth.
      fake.emitted.clear();
      fake.fire(ChatEvents.connect);
      expect(fake.emitted, isEmpty);
      expect(controller.connectionStatus, ConnectionStatus.connected);
    });
  });

  group('selection and logout', () {
    test('selecting a conversation clears the other selection', () {
      controller.selectPeer('bob');
      expect(controller.selectedPeer, 'bob');
      expect(controller.selectedGroup, isNull);

      controller.selectGroup('g1');
      expect(controller.selectedGroup, 'g1');
      expect(controller.selectedPeer, isNull);

      controller.clearSelection();
      expect(controller.selectedPeer, isNull);
      expect(controller.selectedGroup, isNull);
    });

    test('logout clears state, drops keys and disconnects', () {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.activeUsers, <UserInfo>[aliceInfo, bobInfo]);
      fake.fire(
        ChatEvents.privateMessage,
        const PrivateMessage(
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-alice',
          toUsername: 'alice',
          ciphertext: 'c',
          iv: 'i',
          timestamp: 1,
        ),
      );
      expect(controller.users, isNotEmpty);
      expect(controller.messagesForPeer('bob'), isNotEmpty);

      controller.logout();

      // Item 14: the media token must be revoked server-side before the
      // socket drops, so auth:logout is emitted ahead of disconnect.
      expect(fake.payloadsOf(ChatEvents.authLogout), hasLength(1));
      expect(
        fake.emitted.indexWhere((e) => e.$1 == ChatEvents.authLogout),
        lessThan(fake.emitted.indexWhere((e) => e.$1 == ChatEvents.disconnect)),
      );
      expect(controller.me, isNull);
      expect(controller.users, isEmpty);
      expect(controller.groups, isEmpty);
      expect(controller.messagesForPeer('bob'), isEmpty);
      expect(controller.error, isNull);
      expect(controller.isLoading, isFalse);
      expect(fake.disconnectCalled, isTrue);
      // A fresh E2eeSession replaced the old one.
      expect(controller.e2ee.hasSharedKey('bob'), isFalse);
    });
  });

  group('directory and kick votes', () {
    const team = GroupInfo(
      groupId: 'g-team',
      name: 'Team',
      members: <GroupMember>[
        GroupMember(userId: 'u-alice', username: 'alice', isAdmin: true),
        GroupMember(userId: 'u-bob', username: 'bob', isAdmin: false),
        GroupMember(userId: 'u-me', username: 'me', isAdmin: false),
      ],
      createdBy: 'u-alice',
      createdAt: 1000,
    );

    KickTally tally({List<String> votes = const <String>['alice']}) {
      return KickTally(
        groupId: 'g-team',
        username: 'bob',
        votes: votes,
        required: 2,
        status: 'active',
        expiresAt: 1700000000000,
      );
    }

    test('users:directory replaces the snapshot', () {
      fake.fire(ChatEvents.usersDirectory, <String>['alice', 'bob']);
      expect(controller.directory, <String>['alice', 'bob']);

      fake.fire(ChatEvents.usersDirectory, <String>['carol']);
      expect(controller.directory, <String>['carol']);
    });

    test('user:joined appends to the directory only when missing', () {
      fake.fire(ChatEvents.usersDirectory, <String>['alice']);
      fake.fire(ChatEvents.userJoined, bobInfo);
      expect(controller.directory, <String>['alice', 'bob']);

      // A rejoining peer must not create a second entry.
      fake.fire(ChatEvents.userJoined, bobInfo);
      expect(controller.directory, <String>['alice', 'bob']);
    });

    test('active_groups clears tallies and a later tally repopulates', () {
      fake.fire(ChatEvents.groupKickTally, tally());
      expect(controller.kickTallyFor('g-team'), isNotNull);

      fake.fire(ChatEvents.activeGroups, <GroupInfo>[]);
      expect(controller.kickTallyFor('g-team'), isNull);

      fake.fire(
        ChatEvents.groupKickTally,
        tally(votes: <String>['alice', 'bob']),
      );
      expect(controller.kickTallyFor('g-team')?.votes, <String>[
        'alice',
        'bob',
      ]);
    });

    test('group:member:removed for me drops the group, selection and tally', () {
      signInAs('u-me', 'me');
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[team]);
      fake.fire(ChatEvents.groupKickTally, tally());
      controller.selectGroup('g-team');

      fake.fire(
        ChatEvents.groupMemberRemoved,
        const GroupMemberRemovedPayload(
          groupId: 'g-team',
          username: 'me',
          reason: 'removed',
        ),
      );
      expect(controller.groups, isEmpty);
      expect(controller.selectedGroup, isNull);
      expect(controller.kickTallyFor('g-team'), isNull);
      expect(controller.error, 'You were removed from Team.');

      // A group we no longer know falls back to the generic name.
      fake.fire(
        ChatEvents.groupMemberRemoved,
        const GroupMemberRemovedPayload(
          groupId: 'g-unknown',
          username: 'me',
          reason: 'kicked',
        ),
      );
      expect(controller.error, 'You were voted out of the group.');
    });

    test('group:member:removed for someone else keeps my group and stays quiet', () {
      signInAs('u-me', 'me');
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[team]);
      controller.selectGroup('g-team');

      fake.fire(
        ChatEvents.groupMemberRemoved,
        const GroupMemberRemovedPayload(
          groupId: 'g-team',
          username: 'alice',
          reason: 'kicked',
        ),
      );
      expect(controller.groups, <GroupInfo>[team]);
      expect(controller.selectedGroup, 'g-team');
      expect(controller.error, isNull);
    });

    test('group:kick:tally upserts per group id', () {
      const other = KickTally(
        groupId: 'g-other',
        username: 'carol',
        votes: <String>[],
        required: 2,
        status: 'active',
        expiresAt: 1700000000000,
      );
      fake.fire(ChatEvents.groupKickTally, tally());
      fake.fire(ChatEvents.groupKickTally, other);
      expect(controller.kickTallyFor('g-team')?.votes, <String>['alice']);
      expect(controller.kickTallyFor('g-other'), other);

      fake.fire(
        ChatEvents.groupKickTally,
        tally(votes: <String>['alice', 'bob']),
      );
      expect(controller.kickTallyFor('g-team')?.votes, <String>[
        'alice',
        'bob',
      ]);
      expect(controller.kickTallyFor('g-other'), other);
    });

    test('membership methods emit the exact wire events', () {
      controller.addMember('g-team', 'alice');
      controller.removeMember('g-team', 'bob');
      controller.kickVote('g-team', 'carol');

      expect(
        fake.payloadsOf(ChatEvents.groupMemberAdd).single,
        const GroupTargetPayload(groupId: 'g-team', username: 'alice'),
      );
      expect(
        fake.payloadsOf(ChatEvents.groupMemberRemove).single,
        const GroupTargetPayload(groupId: 'g-team', username: 'bob'),
      );
      expect(
        fake.payloadsOf(ChatEvents.groupKickVote).single,
        const GroupTargetPayload(groupId: 'g-team', username: 'carol'),
      );

      expect(ChatEvents.groupMemberAdd, 'group:member:add');
      expect(ChatEvents.groupMemberRemove, 'group:member:remove');
      expect(ChatEvents.groupKickVote, 'group:kick:vote');
      expect(ChatEvents.usersDirectory, 'users:directory');
      expect(ChatEvents.groupMemberRemoved, 'group:member:removed');
      expect(ChatEvents.groupKickTally, 'group:kick:tally');
    });

    test('logout clears the directory and the kick tallies', () {
      fake.fire(ChatEvents.usersDirectory, <String>['alice', 'bob']);
      fake.fire(ChatEvents.groupKickTally, tally());
      expect(controller.directory, isNotEmpty);
      expect(controller.kickTallyFor('g-team'), isNotNull);

      controller.logout();

      expect(controller.directory, isEmpty);
      expect(controller.kickTallyFor('g-team'), isNull);
    });
  });

  group('media', () {
    test('media:token stores the bearer token and a later emit replaces it', () {
      expect(controller.mediaToken, isNull);

      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'token-one'));
      expect(controller.mediaToken, 'token-one');

      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'token-two'));
      expect(controller.mediaToken, 'token-two');
    });

    test('sendMediaMessage uploads the ciphertext and sends a parseable envelope', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-happy'));

      final bytes = _tinyMp4();
      final sent = await controller.sendMediaMessage(
        'bob',
        bytes,
        mime: 'video/mp4',
        name: 'clip.mp4',
      );
      expect(sent, isTrue);
      expect(controller.error, isNull);

      expect(media.uploads, hasLength(1));
      final upload = media.uploads.single;
      expect(upload.token, 'tok-happy');

      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      expect(payload.to, 'bob');
      final envelopeJson =
          await bob.decrypt('alice', payload.ciphertext, payload.iv);
      final descriptor = MediaDescriptor.tryParse(envelopeJson);
      expect(descriptor, isNotNull);
      expect(base64Decode(descriptor!.key), hasLength(32));
      expect(base64Decode(descriptor.iv), hasLength(12));
      expect(descriptor.sha256, sha256Base64(upload.ciphertext));
      expect(descriptor.fileId, upload.fileId);
      expect(descriptor.mime, 'video/mp4');
      expect(descriptor.size, bytes.length);
      expect(descriptor.name, 'clip.mp4');
    });

    test('sendMediaMessage without a media token fails before uploading', () async {
      signInAs('u-alice', 'alice');
      final sent = await controller.sendMediaMessage(
        'bob',
        Uint8List.fromList(const <int>[1, 2, 3]),
        mime: 'video/mp4',
        name: 'clip.mp4',
      );
      expect(sent, isFalse);
      expect(controller.error, 'Not connected. Please try again.');
      expect(media.uploads, isEmpty);
      expect(fake.countOf(ChatEvents.messageSend), 0);
    });

    test('a failed upload shows the error and sends no chat message', () async {
      signInAs('u-alice', 'alice');
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-fail'));
      media.uploadOk = false;

      final sent = await controller.sendMediaMessage(
        'bob',
        _tinyMp4(),
        mime: 'video/mp4',
      );
      expect(sent, isFalse);
      expect(controller.error, 'Upload failed. Please try again.');
      expect(media.uploads, hasLength(1));
      expect(fake.countOf(ChatEvents.messageSend), 0);
    });

    test('oversized files and disallowed mimes use the contract error text', () async {
      final oversized = Uint8List(maxMediaBytes + 1);
      expect(
        await controller.sendMediaMessage('bob', oversized, mime: 'video/mp4'),
        isFalse,
      );
      expect(controller.error, 'File is too large (16 MB max).');
      expect(media.uploads, isEmpty);

      expect(
        await controller.sendMediaMessage(
          'bob',
          Uint8List.fromList(const <int>[1, 2, 3]),
          mime: 'image/tiff',
        ),
        isFalse,
      );
      expect(controller.error, 'Unsupported file type.');
      expect(media.uploads, isEmpty);
      expect(fake.countOf(ChatEvents.messageSend), 0);
    });

    test('a decrypted envelope becomes message.media; raw text stays null', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');

      final descriptor = MediaDescriptor(
        fileId: generateMediaId(),
        key: base64Encode(randomBytes32()),
        iv: base64Encode(randomIv12()),
        sha256: base64Encode(List<int>.filled(32, 4)),
        mime: 'image/png',
        size: 128,
        w: 32,
        h: 32,
        name: 'pic.png',
      );
      final encryptedEnvelope = await bob.encrypt(
        'alice',
        jsonEncode(descriptor.toJson()),
      );
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-alice',
          toUsername: 'alice',
          ciphertext: encryptedEnvelope.ciphertext,
          iv: encryptedEnvelope.iv,
          timestamp: 500,
        ),
      );
      await waitFor(() {
        final messages = controller.messagesForPeer('bob');
        return messages.isNotEmpty && !messages.first.decryptionFailed;
      });
      final mediaMessage = controller.messagesForPeer('bob').single;
      expect(mediaMessage.media, isNotNull);
      expect(mediaMessage.media!.fileId, descriptor.fileId);
      expect(mediaMessage.media!.name, 'pic.png');

      final encryptedText = await bob.encrypt('alice', 'plain old text');
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-alice',
          toUsername: 'alice',
          ciphertext: encryptedText.ciphertext,
          iv: encryptedText.iv,
          timestamp: 501,
        ),
      );
      await waitFor(() {
        final messages = controller.messagesForPeer('bob');
        return messages.length == 2 && !messages.last.decryptionFailed;
      });
      expect(controller.messagesForPeer('bob').last.plaintext, 'plain old text');
      expect(controller.messagesForPeer('bob').last.media, isNull);
    });

    test('loadMedia verifies, decrypts and caches results per fileId', () async {
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-load'));

      final key = randomBytes32();
      final iv = randomIv12();
      final plain = Uint8List.fromList(const <int>[10, 20, 30, 40, 50]);
      final ciphertext = encryptBytes(plain, key, iv);

      MediaDescriptor descriptorFor(String fileId) => MediaDescriptor(
        fileId: fileId,
        key: base64Encode(key),
        iv: base64Encode(iv),
        sha256: sha256Base64(ciphertext),
        mime: 'video/mp4',
        size: plain.length,
      );

      final ready = descriptorFor(generateMediaId());
      media.downloadResult = MediaFetchResult.ready(ciphertext);
      final first = await controller.loadMedia(ready);
      expect(first.status, 'ready');
      expect(first.bytes, orderedEquals(plain));

      // The session cache serves the second request without a refetch.
      final cached = await controller.loadMedia(ready);
      expect(cached.status, 'ready');
      expect(cached.bytes, orderedEquals(plain));
      expect(media.downloads, hasLength(1));

      // A 404-shaped result is cached as expired too.
      final gone = descriptorFor(generateMediaId());
      media.downloadResult = const MediaFetchResult.expired();
      expect((await controller.loadMedia(gone)).status, 'expired');
      expect((await controller.loadMedia(gone)).status, 'expired');
      expect(media.downloads, hasLength(2));

      // Tampered bytes fail the sha check before any decrypt attempt.
      final tampered = descriptorFor(generateMediaId());
      final badBytes = Uint8List.fromList(ciphertext);
      badBytes[0] = badBytes[0] ^ 0xFF;
      media.downloadResult = MediaFetchResult.ready(badBytes);
      expect((await controller.loadMedia(tampered)).status, 'error');
      expect((await controller.loadMedia(tampered)).status, 'error');
      expect(media.downloads, hasLength(3));
    });

    test('large files upload chunked with plan headers and a chunked descriptor', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-big'));

      const chunk = 4 * 1024 * 1024;
      final plain = Uint8List(chunk + 100);
      for (var i = 0; i < plain.length; i++) {
        plain[i] = i & 0xFF;
      }

      final sent = await controller.sendMediaMessage(
        'bob',
        plain,
        mime: 'application/pdf',
        name: 'big.pdf',
      );
      expect(sent, isTrue);
      expect(controller.error, isNull);

      // Two sealed parts on the part endpoint — no single-shot PUT.
      expect(media.uploads, isEmpty);
      expect(media.parts, hasLength(2));
      expect(media.commits, hasLength(1));
      expect(media.commits.single.room, isNull); // DMs stay unattributed (11.4)

      final wireTotal = (chunk + 16) + (100 + 16);
      final first = media.parts[0];
      final second = media.parts[1];
      expect(first.part.length, chunk + 16);
      expect(second.part.length, 100 + 16);
      // Plan headers ride the first part only (wire contract).
      expect(first.planHeaders, <String, String>{
        'X-Upload-Total': '$wireTotal',
        'X-Upload-Chunks': '2',
        'X-Upload-Chunk-Size': '${chunk + 16}',
      });
      expect(second.planHeaders, isEmpty);

      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      final wire = await bob.decrypt('alice', payload.ciphertext, payload.iv);
      final envelope = jsonDecode(wire) as Map<String, dynamic>;
      expect(envelope['n'], 2);
      expect(envelope['cs'], chunk);
      expect(envelope['size'], chunk + 100);
      expect(envelope['mime'], 'application/pdf');
      expect(envelope['name'], 'big.pdf');
      // The anti-swap hash covers the concatenated ciphertext on the wire.
      final concatenated = Uint8List.fromList(<int>[...first.part, ...second.part]);
      expect(envelope['sha256'], sha256Base64(concatenated));
    });

    test('an interrupted chunked upload resumes with only the missing part', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-resume'),
      );

      const chunk = 4 * 1024 * 1024;
      final plain = Uint8List(chunk + 50);
      media.putPartQueue.add('network'); // the first PUT dies mid-flight
      media.partsLanded = <int>[0]; // the server already holds part 0

      final sent = await controller.sendMediaMessage(
        'bob',
        plain,
        mime: 'application/pdf',
      );
      expect(sent, isTrue);
      // Part 0 was landed, so only the gap is re-sent — never the landed part.
      expect(
        media.parts.map((part) => part.index),
        orderedEquals(<int>[0, 1]),
      );
      expect(media.parts[1].part.length, 50 + 16);
      expect(media.commits, hasLength(1));
    });

    test('group uploads claim the room on parts and commit (11.4)', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-room'));
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[groupInfo()]);

      const chunk = 4 * 1024 * 1024;
      final plain = Uint8List(chunk + 10);
      final sent = await controller.sendGroupMediaMessage(
        'g-team',
        plain,
        mime: 'application/pdf',
        name: 'room.pdf',
      );
      expect(sent, isTrue);
      expect(media.parts, hasLength(2));
      expect(media.parts.every((part) => part.room == 'g-team'), isTrue);
      expect(media.commits.single.room, 'g-team');
      expect(media.uploads, isEmpty);
    });

    test('sendMediaFiles sends the caption and album extras inside the envelope', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(ChatEvents.mediaToken, const MediaTokenPayload(token: 'tok-album'));

      final sent = await controller.sendMediaFiles(
        <StagedAttachment>[
          (
            bytes: Uint8List.fromList(const <int>[1, 2, 3]),
            mime: 'application/pdf',
            name: 'a.pdf',
            duration: null,
          ),
          (
            bytes: Uint8List.fromList(const <int>[4, 5, 6]),
            mime: 'application/pdf',
            name: 'b.pdf',
            duration: null,
          ),
        ],
        const ConversationTarget.dm('bob'),
        caption: '  hello there  ',
      );
      expect(sent, isTrue);
      expect(controller.error, isNull);

      // Both files are tiny → single-shot PUTs, each recorded.
      expect(media.uploads, hasLength(2));
      expect(media.parts, isEmpty);

      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      final wire = await bob.decrypt('alice', payload.ciphertext, payload.iv);
      final envelope = jsonDecode(wire) as Map<String, dynamic>;
      expect(envelope['cap'], 'hello there');
      expect(envelope['name'], 'a.pdf');
      final album = envelope['al'] as List;
      expect(album, hasLength(1));
      expect((album.single as Map<String, dynamic>)['name'], 'b.pdf');
    });

    test('loadMedia reassembles chunked ciphertext with derived nonces', () async {
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-reassemble'),
      );

      final key = randomBytes32();
      final iv = randomIv12();
      const cs = 1000;
      final plain = Uint8List(2500);
      for (var i = 0; i < plain.length; i++) {
        plain[i] = (i * 7) & 0xFF;
      }

      final builder = BytesBuilder();
      final cuts = <int>[0, 1000, 2000, 2500];
      for (var index = 0; index < 3; index++) {
        final part = Uint8List.sublistView(plain, cuts[index], cuts[index + 1]);
        builder.add(encryptBytes(part, key, chunkNonce(iv, index)));
      }
      final blob = builder.toBytes();

      final descriptor = MediaDescriptor(
        fileId: generateMediaId(),
        key: base64Encode(key),
        iv: base64Encode(iv),
        sha256: sha256Base64(blob),
        mime: 'application/pdf',
        size: plain.length,
        n: 3,
        cs: cs,
      );
      media.downloadResult = MediaFetchResult.ready(blob);
      final result = await controller.loadMedia(descriptor);
      expect(result.status, 'ready');
      expect(result.bytes, orderedEquals(plain));

      // A descriptor whose layout disagrees with the blob fails closed.
      final mismatched = MediaDescriptor(
        fileId: generateMediaId(),
        key: base64Encode(key),
        iv: base64Encode(iv),
        sha256: sha256Base64(blob),
        mime: 'application/pdf',
        size: plain.length,
        n: 3,
        cs: 900,
      );
      media.downloadResult = MediaFetchResult.ready(blob);
      expect((await controller.loadMedia(mismatched)).status, 'error');
    });
  });

  group('e2ee avatars', () {
    // 1×1 red PNG: a valid decode target for the dart:ui pipeline.
    Uint8List avatarPng() => base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8'
          'z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        );

    /// Roster + key + token, the common setAvatar preconditions.
    Future<E2eeSession> readyToAnnounce() async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      fake.fire(
        ChatEvents.activeUsers,
        const <UserInfo>[aliceInfo, bobInfo],
      );
      fake.fire(ChatEvents.usersDirectory, const <String>['alice', 'bob']);
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-avatar'),
      );
      return bob;
    }

    test('setAvatar uploads the blob and announces to established peers',
        () async {
      final bob = await readyToAnnounce();

      final ok = await controller.setAvatar(avatarPng());
      expect(ok, isTrue);
      expect(controller.error, isNull);

      // Upload through the dedicated /avatar contract.
      expect(media.avatarUploads, hasLength(1));
      final upload = media.avatarUploads.single;
      expect(upload.token, 'tok-avatar');

      // Own mapping renders immediately (spec pipeline step 7).
      final own = controller.avatarOf('alice');
      expect(own, isNotNull);
      expect(own!.f, upload.fileId);

      // One DM announce; decrypts back to the exact entry, with `s` being
      // the sha256 of the ciphertext (spec wire step 1).
      await waitFor(() => fake.countOf(ChatEvents.messageSend) == 1);
      final payload =
          fake.payloadsOf(ChatEvents.messageSend).single as EncryptedMessagePayload;
      expect(payload.to, 'bob');
      final wire =
          await bob.decrypt('alice', payload.ciphertext, payload.iv);
      final entry = parseAvatarEnvelope(wire);
      expect(entry, isNotNull);
      expect(entry!.f, upload.fileId);
      expect(entry.k, own.k);
      expect(entry.s, sha256Base64(upload.ciphertext));
      expect(entry.ts, own.ts);
    });

    test('peers without a shared key are skipped silently', () async {
      signInAs('u-alice', 'alice');
      fake.fire(
        ChatEvents.activeUsers,
        const <UserInfo>[aliceInfo, bobInfo],
      );
      fake.fire(ChatEvents.usersDirectory, const <String>['alice', 'bob']);
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-avatar'),
      );

      final ok = await controller.setAvatar(avatarPng());
      expect(ok, isTrue);
      expect(fake.countOf(ChatEvents.messageSend), 0);
      expect(controller.error, isNull);
      // The mapping still renders locally.
      expect(controller.avatarOf('alice'), isNotNull);
    });

    test('setAvatar fans out to group members, skipping keyless ones',
        () async {
      final bob = await readyToAnnounce();
      const group = GroupInfo(
        groupId: 'g-1',
        name: 'Team',
        members: <GroupMember>[
          GroupMember(userId: 'u-alice', username: 'alice', isAdmin: true),
          GroupMember(userId: 'u-bob', username: 'bob', isAdmin: false),
          GroupMember(userId: 'u-carol', username: 'carol', isAdmin: false),
        ],
        createdBy: 'u-alice',
        createdAt: 1,
      );
      fake.fire(ChatEvents.activeGroups, const <GroupInfo>[group]);

      final ok = await controller.setAvatar(avatarPng());
      expect(ok, isTrue);

      await waitFor(() => fake.countOf(ChatEvents.groupMessageSend) == 1);
      final send =
          fake.payloadsOf(ChatEvents.groupMessageSend).single as GroupEncryptedPayload;
      expect(send.groupId, 'g-1');
      // Self + bob; carol has no shared key and is skipped.
      expect(
        send.ciphertexts.map((c) => c.to),
        unorderedEquals(<String>['alice', 'bob']),
      );
      final forBob =
          send.ciphertexts.singleWhere((c) => c.to == 'bob');
      final wire =
          await bob.decrypt('alice', forBob.ciphertext, forBob.iv);
      final entry = parseAvatarEnvelope(wire);
      expect(entry, isNotNull);
      expect(entry!.f, controller.avatarOf('alice')!.f);
    });

    test('removeAvatar clears locally and announces the clear envelope',
        () async {
      final bob = await readyToAnnounce();
      await controller.setAvatar(avatarPng());
      expect(controller.avatarOf('alice'), isNotNull);
      // Let the set-announce land so the clear envelope is unambiguous.
      await waitFor(() => fake.countOf(ChatEvents.messageSend) == 1);

      expect(await controller.removeAvatar(), isTrue);
      expect(controller.avatarOf('alice'), isNull);

      await waitFor(() => fake.countOf(ChatEvents.messageSend) == 2);
      final payloads = fake.payloadsOf(ChatEvents.messageSend);
      expect(payloads, hasLength(2));
      final last = payloads.last as EncryptedMessagePayload;
      final wire = await bob.decrypt('alice', last.ciphertext, last.iv);
      final entry = parseAvatarEnvelope(wire);
      expect(entry, isNotNull);
      expect(entry!.isClear, isTrue);
      expect(entry.ts, greaterThan(0));
    });

    test('an inbound avatar envelope never becomes a message', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      final payload = await bob.encrypt(
        'alice',
        wrapAvatarEnvelope(
          AvatarEntry(f: 'their-file', k: 'QUJD', i: 'REVG', s: 'U0hB', ts: 500),
        ),
      );
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          id: 'av-1',
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-me',
          toUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          timestamp: 600,
        ),
      );

      await waitFor(() => controller.avatarOf('bob') != null);
      expect(controller.avatarOf('bob')!.f, 'their-file');
      expect(controller.messagesForPeer('bob'), isEmpty);
      expect(
        controller.unreadFor(const ConversationTarget.dm('bob')).count,
        0,
      );
    });

    test('a stale avatar announcement never replaces a newer mapping',
        () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');

      Future<void> announce(int ts, String f) async {
        final payload = await bob.encrypt(
          'alice',
          wrapAvatarEnvelope(
            AvatarEntry(f: f, k: 'QUJD', i: 'REVG', s: 'U0hB', ts: ts),
          ),
        );
        fake.fire(
          ChatEvents.privateMessage,
          PrivateMessage(
            id: 'av-$ts',
            from: 'u-bob',
            fromUsername: 'bob',
            to: 'u-me',
            toUsername: 'alice',
            ciphertext: payload.ciphertext,
            iv: payload.iv,
            timestamp: ts,
          ),
        );
      }

      await announce(1000, 'newer');
      await waitFor(() => controller.avatarOf('bob')?.f == 'newer');
      await announce(500, 'older');
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(controller.avatarOf('bob')!.f, 'newer');
    });

    test('avatarImage fetches, verifies, decrypts and caches', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      final plain = avatarPng();
      final sealed = encryptAvatar(plain);
      final payload = await bob.encrypt(
        'alice',
        wrapAvatarEnvelope(
          AvatarEntry(
            f: 'file-av',
            k: sealed.key,
            i: sealed.iv,
            s: sealed.sha256,
            ts: 10,
          ),
        ),
      );
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          id: 'av-fetch',
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-me',
          toUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          timestamp: 11,
        ),
      );
      await waitFor(() => controller.avatarOf('bob') != null);
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-fetch'),
      );
      media.downloadResult = MediaFetchResult.ready(sealed.ciphertext);

      final bytes = await controller.avatarImage('bob');
      expect(bytes, orderedEquals(plain));
      expect(media.avatarDownloads, hasLength(1));
      expect(media.avatarDownloads.single.token, 'tok-fetch');

      // Session cache: no second download.
      expect(await controller.avatarImage('bob'), orderedEquals(plain));
      expect(media.avatarDownloads, hasLength(1));
    });

    test('a substituted blob fails the sha check and is not re-fetched',
        () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      final payload = await bob.encrypt(
        'alice',
        wrapAvatarEnvelope(
          AvatarEntry(f: 'file-bad', k: 'QUJD', i: 'REVG', s: 'U0hB', ts: 10),
        ),
      );
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          id: 'av-bad',
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-me',
          toUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          timestamp: 11,
        ),
      );
      await waitFor(() => controller.avatarOf('bob') != null);
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-bad'),
      );
      media.downloadResult = MediaFetchResult.ready(
        Uint8List.fromList(const <int>[1, 2, 3, 4, 5]),
      );

      expect(await controller.avatarImage('bob'), isNull);
      expect(await controller.avatarImage('bob'), isNull);
      expect(media.avatarDownloads, hasLength(1));
    });

    test('setAvatar fail-closed paths: no token, failed upload, bad image',
        () async {
      signInAs('u-alice', 'alice');

      // No media token yet.
      expect(await controller.setAvatar(avatarPng()), isFalse);
      expect(controller.error, 'Not connected. Please try again.');
      expect(media.avatarUploads, isEmpty);

      // Upload rejected by the server.
      fake.fire(
        ChatEvents.mediaToken,
        const MediaTokenPayload(token: 'tok-fail'),
      );
      media.uploadOk = false;
      expect(await controller.setAvatar(avatarPng()), isFalse);
      expect(controller.error, 'Avatar upload failed. Please try again.');
      expect(controller.avatarOf('alice'), isNull);
      expect(fake.countOf(ChatEvents.messageSend), 0);

      // Undecodable input never reaches the upload step.
      media.uploadOk = true;
      expect(
        await controller.setAvatar(Uint8List.fromList(const <int>[1, 2, 3])),
        isFalse,
      );
      expect(
        controller.error,
        'Could not process that image. Please use a JPG or PNG.',
      );
      expect(media.avatarUploads, hasLength(1)); // only the failed attempt
    });

    test('logout drops the avatar mapping', () async {
      signInAs('u-alice', 'alice');
      final bob = E2eeSession();
      await establishKeyWith(bob, 'bob');
      final payload = await bob.encrypt(
        'alice',
        wrapAvatarEnvelope(
          AvatarEntry(f: 'their-file', k: 'QUJD', i: 'REVG', s: 'U0hB', ts: 500),
        ),
      );
      fake.fire(
        ChatEvents.privateMessage,
        PrivateMessage(
          id: 'av-logout',
          from: 'u-bob',
          fromUsername: 'bob',
          to: 'u-me',
          toUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          timestamp: 600,
        ),
      );
      await waitFor(() => controller.avatarOf('bob') != null);

      controller.logout();
      expect(controller.avatarOf('bob'), isNull);
    });
  });
}
