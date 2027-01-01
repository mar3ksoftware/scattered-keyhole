// ── Chat state controller ─────────────────────────────────────────────────
//
// Dart port of `frontend/src/context/ChatContext.tsx`. A single ChangeNotifier
// that owns the Socket.IO connection (through [SocketService]), the E2EE
// session, and every piece of chat state the UI renders:
//
//   * connection lifecycle + stored-credential re-auth on reconnect,
//   * guest join / register / login flows,
//   * active users and groups with web-identical upsert semantics,
//   * private messages grouped per peer username and group messages per
//     groupId, deduped by their wire identity (see [PrivateMessage.dedupeKey]),
//   * deferred E2EE decryption: ciphertexts are kept until the shared key
//     arrives, then decrypted in place,
//   * friendly, human-readable error text for backend reason codes.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;
import 'package:shared_preferences/shared_preferences.dart';

import '../calls/call_chat.dart';
import '../calls/call_hand.dart';
import '../calls/call_transport.dart';
import '../calls/recent_calls.dart';
import '../calls/sfu_e2ee.dart';
import '../calls/sfu_transport.dart';
import '../calls/speaker.dart';
import '../crypto/device_crypto.dart';
import '../crypto/e2ee.dart';
import '../crypto/e2ee_session.dart';
import '../crypto/media_crypto.dart';
import '../crypto/media_scrub.dart';
import '../models/models.dart';
import '../net/media_client.dart';
import '../net/push_bridge.dart';
import '../net/secure_screen.dart';
import './audio_settings.dart';
import './avatar_store.dart';
import './audio_devices.dart';
import './device_id.dart';
import './devices_controller.dart';
import './linked_device.dart';
import './quick_login.dart';
import '../net/socket_service.dart';
import '../utils/conversation_keys.dart';
import '../utils/envelope.dart';
import '../utils/invite.dart';
import '../utils/avatar.dart';
import '../utils/blocks.dart';
import '../utils/group_meta.dart';
import '../utils/mentions.dart';
import '../utils/pins.dart';
import '../utils/polls.dart';
import '../utils/profile.dart';
import '../utils/purge.dart' as purge;import '../utils/timer.dart';
import '../utils/uuid.dart';

/// Connection lifecycle as observed by the UI.
enum ConnectionStatus { connecting, connected, disconnected }

// ── Stored credentials ────────────────────────────────────────────────────
//
// Kept in memory only — never persisted, exactly like `credentialsRef` in the
// web client.

sealed class _StoredCredentials {
  const _StoredCredentials();
}

final class _GuestCredentials extends _StoredCredentials {
  const _GuestCredentials(this.username);

  final String username;
}

final class _LoginCredentials extends _StoredCredentials {
  const _LoginCredentials(this.username, this.password, this.pin);

  final String username;
  final String password;
  final String? pin;
}

// ── Message bookkeeping ───────────────────────────────────────────────────

/// One message inside a per-peer or per-group bucket, keyed by its wire
/// identity so re-deliveries replace instead of duplicate.
class _Entry<T> {
  const _Entry(this.key, this.value);

  final String key;
  final T value;
}

/// An optimistic tier-1 operation awaiting a possible `message_rejected`;
/// the rejection carries no correlation id, so rollbacks are matched
/// newest-first within a short window (mirrors `PendingOp` on the web).
class _PendingOp {
  const _PendingOp(this.at, this.undo);

  final int at;
  final void Function() undo;
}

const int _pendingOpTtlMs = 5000;

/// A no-op placeholder op: unrelated emits (plain sends, typing, receipts)
/// register one so their own rejection pops this instead of a real rollback.
void _noopOp() {}

/// A received private message waiting for its shared key to arrive.
class _PendingPrivate {
  const _PendingPrivate({
    required this.key,
    required this.wire,
    required this.decryptWith,
    required this.isOwn,
  });

  final String key;
  final PrivateMessage wire;

  /// Username whose shared key decrypts this message (the recipient for our
  /// own echoed messages, the sender otherwise).
  final String decryptWith;
  final bool isOwn;
}

/// A received group message waiting for the sender's shared key to arrive.
class _PendingGroup {
  const _PendingGroup({
    required this.key,
    required this.wire,
    required this.myEntry,
    required this.decryptWith,
    required this.isOwn,
  });

  final String key;
  final GroupMessage wire;

  /// The ciphertext addressed to us — the only copy we can decrypt.
  final GroupCiphertext myEntry;
  final String decryptWith;
  final bool isOwn;
}

// ── Controller ────────────────────────────────────────────────────────────

/// One staged attachment handed to [ChatController.sendMediaFiles]
/// (item 11.1): bytes already read from disk, their MIME, display name
/// and optional voice duration.
typedef StagedAttachment = ({
  Uint8List bytes,
  String mime,
  String? name,
  num? duration,
});

/// Application-level chat state, mirroring the web `ChatContext`.
class ChatController extends ChangeNotifier implements AvatarSource {
  ChatController({
    required this._socket,
    E2eeSession? e2ee,
    this._mediaClient,
    this._serverUrl,
    this._errorClearDelay = const Duration(seconds: 5),
    this._sharedKeyTimeoutMs = 3000,
    this.typingRepeatDelay = const Duration(milliseconds: 4000),
    this.typingHideDelay = const Duration(milliseconds: 6000),
    CallTransport Function()? callTransportFactory,
    SfuTransport Function()? sfuTransportFactory,
    AudioSettings? audioSettings,
    PushBridge? pushBridge,
  })  : _e2ee = e2ee ?? E2eeSession(),
        _callTransportFactory = callTransportFactory ?? WebRtcCallTransport.new,
        _sfuTransportFactory = sfuTransportFactory ?? defaultSfuTransport,
        _audioSettings = audioSettings ?? AudioSettings.defaults,
        _pushBridge = pushBridge ?? const NoopPushBridge() {
    _e2ee.onKeyReady = _handleE2eeKeyReady;
    // Item 14: this install's stable device id must be warm before the
    // first auth payload goes out; the socket below can connect instantly.
    unawaited(DeviceIdentity.preload());
    _devices = DevicesController(
      socket: _socket,
      exportKeySync: () async => jsonEncode(await _e2ee.exportState()),
      importKeySync: (state) => _e2ee.importState(state),
      getUserId: () => _me?.userId,
      onLoginError: (reason) => _showError(deviceLoginErrorText(reason)),
      onNotice: _showError,
    );
    // Item 14: only a push-capable bridge (FCM play flavor) may expose the
    // push toggle; the noop F-Droid bridge keeps it hidden.
    _devices.setPushSupported(_pushBridge.hasCapability);
    _tokenRefreshSub = _pushBridge.onTokenRefresh.listen((token) {
      if (_me != null) _devices.registerPushToken(token);
    });
    unawaited(_loadPrivacyMode());
    unawaited(loadBlocked());
    unawaited(_avatars.load());
    _listen();
    connect();
  }

  /// Convenience constructor that owns a real [IoSocketService] connected to
  /// [serverUrl]. Use `http://10.0.2.2:3000` from the Android emulator.
  factory ChatController.forServer({
    String serverUrl = SocketService.defaultUrl,
    E2eeSession? e2ee,
    Duration errorClearDelay = const Duration(seconds: 5),
    int sharedKeyTimeoutMs = 3000,
    PushBridge? pushBridge,
  }) {
    return ChatController(
      socket: IoSocketService(url: serverUrl),
      e2ee: e2ee,
      mediaClient: HttpMediaClient(baseUrl: serverUrl),
      serverUrl: serverUrl,
      errorClearDelay: errorClearDelay,
      sharedKeyTimeoutMs: sharedKeyTimeoutMs,
      pushBridge: pushBridge,
    );
  }

  final SocketService _socket;

  // ── Item 14: device registry / pairing / push ──────────────────────────
  late final DevicesController _devices;
  final PushBridge _pushBridge;
  StreamSubscription<String>? _tokenRefreshSub;

  /// Device pairing state machine behind Settings → Devices & push.
  DevicesController get devices => _devices;

  /// Whether the active [PushBridge] can deliver pushes (play flavor only).
  bool get pushSupported => _devices.pushSupported;

  /// Push opt-in flag for this device's row (default off).
  bool get pushEnabled => _devices.pushEnabled;

  /// Flips the per-device push toggle: capability-gated, registers the
  /// token first when enabling (the server only routes to stored tokens).
  Future<void> setPushEnabled(bool enabled) async {
    if (!_pushBridge.hasCapability) return;
    if (enabled) {
      await _pushBridge.requestPermission();
      final token = await _pushBridge.getToken();
      if (token != null && token.isNotEmpty) {
        _devices.registerPushToken(token);
      }
    }
    _devices.setPushEnabled(enabled);
  }

  /// Stores this device's FCM token on our row after every successful
  /// auth (the row exists because auth payloads carry the deviceId).
  Future<void> _maybeRegisterPushToken() async {
    if (!_pushBridge.hasCapability || _me == null) return;
    final token = await _pushBridge.getToken();
    if (token == null || token.isEmpty || _disposed) return;
    if (_me == null) return;
    _devices.registerPushToken(token);
  }

  /// Transport for `PUT`/`GET /media`; null in tests that fake it.
  final MediaClient? _mediaClient;

  /// Backend origin used by [_mediaClient].
  final String? _serverUrl;

  /// Owns the ECDH keypair and per-peer shared keys; replaced on logout.
  E2eeSession _e2ee;

  final Duration _errorClearDelay;
  final int _sharedKeyTimeoutMs;

  /// Outgoing typing cadence: re-emit `typing:send` at this interval while a
  /// burst is live (web `TYPING_REPEAT_MS`).
  final Duration typingRepeatDelay;

  /// Receiver-side auto-hide: an incoming indicator disappears after this
  /// even if `active:false` never arrives (web `TYPING_HIDE_MS`).
  final Duration typingHideDelay;

  /// Builds the media transport for each call. Tests inject a fake here;
  /// production uses the `flutter_webrtc` implementation.
  final CallTransport Function() _callTransportFactory;

  /// Builds the SFU room transport for `sfu`-topology group calls. Tests
  /// inject a fake so no LiveKit platform channel is opened.
  final SfuTransport Function() _sfuTransportFactory;

  /// User audio preferences (roadmap 8c). Persisted separately; kept in
  /// memory here so call code can read them synchronously.
  AudioSettings _audioSettings;

  bool _notifMuted = false;
  // ── Privacy-only mode (per device) ──────────────────────────────────────
  // The privacy dial: when on, conversations without an explicit timer
  // send with the 24h default. Loaded lazily from prefs (best-effort) and
  // applied to every outgoing exp stamp via _effectiveTimerFor.
  bool _privacyOnly = false;
  bool _privacyTouched = false;

  final Set<String> _starredIds = <String>{};

  bool _callMuted = false;
  bool _callVideoOff = false;
  bool _pttHeld = false;
  bool _speakerOn = false;

  bool get callMuted => _callMuted;

  /// True while the local camera is toggled off on the active call.
  bool get callVideoOff => _callVideoOff;
  bool get speakerOn => _speakerOn;

  /// Default typing hide window, in milliseconds (spec C1: 6 s).
  static const int typingHideMs = 6000;

  /// Default typing repeat cadence, in milliseconds (spec C1: 4 s).
  static const int typingRepeatMs = 4000;

  final List<Unsubscribe> _subscriptions = <Unsubscribe>[];
  Timer? _errorTimer;
  bool _disposed = false;

  // ── State ──────────────────────────────────────────────────────────────

  ConnectionStatus _connectionStatus = ConnectionStatus.connecting;
  ActiveUser? _me;
  List<UserInfo> _users = <UserInfo>[];
  List<GroupInfo> _groups = <GroupInfo>[];
  List<String> _directory = <String>[];
  final Map<String, KickTally> _kickTallies = <String, KickTally>{};
  String? _selectedPeer;
  String? _selectedGroup;
  bool _isLoading = false;
  String? _error;

  _StoredCredentials? _credentials;
  String? _pendingGuest;

  String? _mediaToken;
  final Map<String, MediaFetchResult> _mediaByFileId = <String, MediaFetchResult>{};
  final Map<String, Future<MediaFetchResult>> _mediaInFlight =
      <String, Future<MediaFetchResult>>{};

  /// Local avatar mapping + decrypted-image cache (item 10.1). Client-only
  /// state; the server never sees the map.
  final AvatarStore _avatars = AvatarStore();

  final Map<String, List<_Entry<DecryptedMessage>>> _privateByPeer =
      <String, List<_Entry<DecryptedMessage>>>{};
  final Map<String, List<_Entry<DecryptedGroupMessage>>> _groupByGroup =
      <String, List<_Entry<DecryptedGroupMessage>>>{};
  final Map<String, _PendingPrivate> _pendingPrivate = <String, _PendingPrivate>{};
  final Map<String, _PendingGroup> _pendingGroup = <String, _PendingGroup>{};

  // ── Tier-1 state ──────────────────────────────────────────────────────

  /// Per-conversation unread counters (C7), keyed `dm:{username}` /
  /// `group:{groupId}`. Client-side only — never persisted.
  final Map<String, UnreadEntry> _unread = <String, UnreadEntry>{};

  /// Wire dedupe keys that already incremented unread; a deferred
  /// decryption may reveal a mention afterwards without double-counting.
  final Set<String> _unreadCounted = <String>{};

  /// Reactions per target message id → emoji → usernames (C5).
  final Map<String, Map<String, Set<String>>> _reactions =
      <String, Map<String, Set<String>>>{};

  /// DM peer → highest `receipt:read` upTo received from them (C2).
  final Map<String, int> _readUpTo = <String, int>{};

  /// Poll tallies per pollId → voter username → cast ballot (index,
  /// set or ranking order — Item 12.3); a later vote from the same voter
  /// replaces the earlier one (spec B3).
  final Map<String, Map<String, PollBallot>> _pollTallies =
      <String, Map<String, PollBallot>>{};

  /// Poll ids that have been closed (by us optimistically or by a relay).
  final Set<String> _pollsClosed = <String>{};

  /// Item 12.4: device-local block list — never synced, server-blind.
  List<String> _blocked = <String>[];

  /// Item 12.1: invite metadata per groupId (moderator view; key-less).
  final Map<String, List<GroupInviteDto>> _groupInvites =
      <String, List<GroupInviteDto>>{};

  /// Item 12.2: pending join requests per groupId (moderator view).
  final Map<String, List<GroupJoinRequestDto>> _joinRequests =
      <String, List<GroupJoinRequestDto>>{};

  /// Conversation typing keys → expiry of the last active flag (C1).
  final Map<String, int> _typing = <String, int>{};

  /// Known profiles keyed by username (C9).
  final Map<String, ProfileEntry> _profiles = <String, ProfileEntry>{};

  /// Outgoing typing burst: the live conversation and its repeat timer.
  ConversationTarget? _typingTarget;
  bool _typingBurstActive = false;
  Timer? _typingRepeatTimer;

  /// Receiver-side auto-hide timers, keyed like [_typing].
  final Map<String, Timer> _typingHideTimers = <String, Timer>{};

  /// Highest `receipt:read` upTo already sent per peer — keeps repeats off
  /// the shared rate-limit bucket (C2).
  final Map<String, int> _lastSentReceipt = <String, int>{};

  /// Optimistic react/edit/delete/profile ops awaiting a possible
  /// `message_rejected`; rollbacks are matched newest-first within the TTL.
  final List<_PendingOp> _pendingOps = <_PendingOp>[];

  // ── Tier-3 state ──────────────────────────────────────────────────────

  /// Pinned message id per conversation key (single slot, client-side).
  Map<String, String> _pinned = <String, String>{};

  /// DM disappearing timers keyed `dm:<peer>` (seconds).
  Map<String, int> _dmDisappearing = <String, int>{};

  /// Periodic expiry sweeper (spec C).
  Timer? _purgeTimer;
  /// Whether the app currently has focus (C7's background rule).
  bool _appFocused = true;

  // ── Call state (Tier-8a) ──────────────────────────────────────────────

  CallState _callState = CallState.idle;
  String? _callPeer;

  /// Live transport for the current call, null while idle.
  CallTransport? _call;

  /// SDP offer received while the call was still ringing; consumed by
  /// [acceptCall].
  String? _pendingOfferSdp;

  /// ICE candidates that arrived before a remote description existed.
  final List<String> _pendingIce = <String>[];

  /// Whether the peer connection has a remote description yet — the gate for
  /// applying candidates immediately instead of queueing them.
  bool _callRemoteDescriptionSet = false;

  // ── Group call state (mesh + SFU) ─────────────────────────────────────

  GroupCallState _groupCallState = GroupCallState.idle;
  String? _groupCallId;
  String _groupCallTopology = CallTopology.mesh;

  /// Participants keyed by wire userId (the identity inbound relays carry).
  final Map<String, GroupCallParticipant> _groupCallParticipants =
      <String, GroupCallParticipant>{};

  /// One peer connection per participant, keyed the same way.
  final Map<String, CallTransport> _groupCallTransports =
      <String, CallTransport>{};

  /// Transport that owns the shared capture stream for every mesh peer
  /// connection. Closed once, on leave, so peer teardown never stops the
  /// tracks the others still use.
  CallTransport? _groupCallCapture;

  /// Peers whose remote description is applied; ICE waits until then.
  final Set<String> _groupCallRemoteReady = <String>{};

  /// Candidates that arrived before their peer's remote description.
  final Map<String, List<String>> _groupCallPendingIce =
      <String, List<String>>{};

  /// Peers that announced themselves while our roster was still in flight.
  /// They are absent from that snapshot, so we offer to them on activation.
  final Set<String> _groupCallLateJoiners = <String>{};

  /// Live SFU room for `sfu`-topology calls; null for mesh.
  SfuTransport? _sfu;

  /// Usernames of the mesh peers currently in the call, used as the outbound
  /// `to` field (the server resolves it with `getUserByUsername`).
  final Map<String, String> _groupCallUsernames = <String, String>{};

  // ── Item 13: in-call chat, hands, redial, share, speaker, SFU key ───────
  //
  // All call-scoped state is memory-only: wiped when the call ends, never
  // persisted, and (except the redial list) wiped on logout as well.

  /// 1:1 in-call transcript, wiped when the call ends.
  final List<CallChatMessage> _callChat = <CallChatMessage>[];

  /// 1:1 raised-hand pair (ours + the peer's), reset at call start.
  CallHandPair _callHand = callHandDown;

  /// Redial list — survives call end, wiped on logout (client RAM only).
  final List<RecentCall> _recentCalls = <RecentCall>[];

  /// Local screen-share stream for the 1:1 call, null while not sharing.
  webrtc.MediaStream? _callShareStream;
  bool _callSharing = false;

  /// Remote peer's share badge (1:1), driven by the `sk-share` channel.
  bool _callPeerSharing = false;

  /// 1:1 local preview: a stream whose identity changes with the
  /// previewed track so renderers re-bind (camera ↔ screen).
  webrtc.MediaStream? _localPreview;

  /// Group in-call transcript, wiped when the call ends.
  final List<CallChatMessage> _groupCallChat = <CallChatMessage>[];

  /// Raised hands keyed by wire userId (roster/relay shape).
  final Map<String, bool> _groupCallHands = <String, bool>{};

  /// Local screen-share stream for a mesh group call.
  webrtc.MediaStream? _groupShareStream;
  bool _groupSharing = false;

  /// Mesh peers currently sharing, keyed by wire userId — the `sk-share`
  /// data-channel badge (SFU badges come from the LiveKit publication).
  final Map<String, bool> _groupPeerSharing = <String, bool>{};

  /// Group local preview (mesh), same re-bind contract as [_localPreview].
  webrtc.MediaStream? _groupLocalPreview;

  /// Loudest mesh speaker above the threshold, or null.
  String? _groupSpeakingUserId;

  /// Last sampled inbound audio levels per mesh peer (userId → 0..1).
  final Map<String, double> _meshLevels = <String, double>{};

  /// Periodic mesh speaker sampler; active only while a mesh call is live.
  Timer? _speakerTimer;

  /// Active SFU SFrame key + generator, wiped on call end.
  SfuKeyState? _sfuKeyState;

  /// Debounced SFU key fan-out (same 400 ms cadence as the web client).
  Timer? _sfuKeyTimer;

  /// Sequence for preview stream identities.
  int _previewSeq = 0;

  /// Generation guards: a preview refresh that finishes after a newer one
  /// started must not clobber the fresher surface.
  int _localPreviewGen = 0;
  int _groupPreviewGen = 0;

  /// Guards overlapping mesh speaker stat polls.
  bool _speakerSampling = false;

  // ── Getters ────────────────────────────────────────────────────────────

  ConnectionStatus get connectionStatus => _connectionStatus;

  /// The locally authenticated identity, or null when logged out.
  ActiveUser? get me => _me;

  List<UserInfo> get users => List<UserInfo>.unmodifiable(_users);

  List<GroupInfo> get groups => List<GroupInfo>.unmodifiable(_groups);

  /// Every known username from the `users:directory` snapshot.
  List<String> get directory => List<String>.unmodifiable(_directory);

  /// The current vote-kick tally for [groupId], if one is open or terminal.
  KickTally? kickTallyFor(String groupId) => _kickTallies[groupId];

  /// Username of the selected private conversation, if any.
  String? get selectedPeer => _selectedPeer;

  /// Id of the selected group conversation, if any.
  String? get selectedGroup => _selectedGroup;

  /// True while a join/register/login attempt is in flight.
  bool get isLoading => _isLoading;

  /// Transient, user-facing error text (cleared automatically).
  String? get error => _error;

  /// Backend origin this controller talks to, when known.
  String? get serverUrl => _serverUrl;

  /// Bearer token for the `/media` HTTP endpoints (null until the server
  /// sends `media:token`, cleared on logout).
  String? get mediaToken => _mediaToken;

  /// Local mapping entry for [username] (null = letter placeholder).
  @override
  AvatarEntry? avatarOf(String username) => _avatars.get(username);

  E2eeSession get e2ee => _e2ee;

  /// Peer usernames that have at least one private message.
  List<String> get conversationPeers => List<String>.unmodifiable(_privateByPeer.keys);

  /// Group ids that have at least one group message.
  List<String> get groupConversationIds => List<String>.unmodifiable(_groupByGroup.keys);

  /// Private conversation with [peerUsername], oldest first.
  List<DecryptedMessage> messagesForPeer(String peerUsername) {
    final entries = _privateByPeer[peerUsername];
    if (entries == null) return const <DecryptedMessage>[];
    return List<DecryptedMessage>.unmodifiable(entries.map((entry) => entry.value));
  }

  /// Group conversation with [groupId], oldest first.
  List<DecryptedGroupMessage> groupMessagesFor(String groupId) {
    final entries = _groupByGroup[groupId];
    if (entries == null) return const <DecryptedGroupMessage>[];
    return List<DecryptedGroupMessage>.unmodifiable(entries.map((entry) => entry.value));
  }

  // ── Tier-1 getters ────────────────────────────────────────────────────

  /// Unread state per conversation key (`dm:{username}` / `group:{groupId}`).
  Map<String, UnreadEntry> get unread => Map<String, UnreadEntry>.unmodifiable(_unread);

  /// Whether the app currently has focus (mirror of the web
  /// `document.hasFocus() && visibilityState === 'visible'`).
  bool get appFocused => _appFocused;

  /// The unread badge label for [target], or null when nothing is unread.
  /// Counts above 99 collapse to `99+` (spec D).
  String? unreadBadgeFor(ConversationTarget target) {
    final count = _unread[_unreadKey(target)]?.count ?? 0;
    if (count == 0) return null;
    return count > 99 ? '99+' : '$count';
  }

  /// Unread entry for [target] (zeroed when never seen).
  UnreadEntry unreadFor(ConversationTarget target) =>
      _unread[_unreadKey(target)] ?? const UnreadEntry();

  /// Whether [target] holds an unread mention of the current user (C7).
  bool hasMentionFor(ConversationTarget target) =>
      _unread[_unreadKey(target)]?.mention == true;

  /// Highest `receipt:read` upTo received from DM [peer] (C2).
  int readUpToFor(String peer) => _readUpTo[peer] ?? 0;

  /// Known profile for [username], when the server has sent one.
  ProfileEntry? profileFor(String username) => _profiles[username];

  /// Display name for [username] with the username as fallback (C9).
  @override
  String displayNameOf(String username) {
    final display = _profiles[username]?.displayName;
    return (display == null || display.isEmpty) ? username : display;
  }

  /// Status text for [username]; '' when unset (C9).
  String statusOf(String username) => _profiles[username]?.status ?? '';

  // ── Tier-3 getters ────────────────────────────────────────────────────

  /// Pinned message id for [key], when one is set.
  String? pinnedMessageId(String key) => _pinned[key];

  /// All pinned slots (conversation key -> message id).
  Map<String, String> get pins => Map<String, String>.unmodifiable(_pinned);

  /// DM disappearing timers (key `dm:<peer>` -> seconds).
  Map<String, int> get dmDisappearing =>
      Map<String, int>.unmodifiable(_dmDisappearing);

  /// Timer seconds currently in force for [target]: the stored value, or
  /// the privacy-mode default when no timer is set.
  int timerSecondsFor(ConversationTarget target) => _effectiveTimerFor(target);

  /// Effective timer for [target]: privacy-only mode supplies the 24h
  /// default when no explicit timer is set. Send stamps and the timer menu
  /// both read this, so what the user sees is what actually expires.
  int _effectiveTimerFor(ConversationTarget target) => effectiveTimerSeconds(
        timerSecondsOf(_groups, _dmDisappearing, target),
        _privacyOnly,
      );

  Future<String?> safetyNumberFor(String peerUsername) =>
      _e2ee.getSafetyNumber(peerUsername);

  /// Usernames currently typing in the DM [peer] or group [groupId], in
  /// roster order; our own name is never included (C1).
  List<String> typingUsernamesIn({String? peer, String? groupId}) {
    final id = groupId;
    if (id != null) {
      final groupIndex = _groups.indexWhere((g) => g.groupId == id);
      if (groupIndex == -1) return const <String>[];
      final myUsername = _me?.username;
      return <String>[
        for (final member in _groups[groupIndex].members)
          if (member.username != myUsername &&
              _typing.containsKey('group:$id:${member.username}'))
            member.username,
      ];
    }
    final username = peer;
    if (username == null) return const <String>[];
    return _typing.containsKey('dm:$username') ? <String>[username] : const <String>[];
  }

  /// Reactions on message [targetId]: emoji → usernames (C5).
  Map<String, Set<String>> reactionsFor(String targetId) {
    final agg = _reactions[targetId];
    if (agg == null) return const <String, Set<String>>{};
    return Map<String, Set<String>>.unmodifiable(agg);
  }

  /// Poll tallies for [pollId]: voter username → cast ballot (spec B3 /
  /// Item 12.3 — index for single/quiz, index set for multi, full order
  /// for ranked). Empty when nobody has voted yet.
  Map<String, PollBallot> pollTalliesFor(String pollId) {
    final tallies = _pollTallies[pollId];
    if (tallies == null) return const <String, PollBallot>{};
    return Map<String, PollBallot>.unmodifiable(tallies);
  }

  /// Whether the poll with [pollId] has been closed (spec B3).
  bool isPollClosed(String pollId) => _pollsClosed.contains(pollId);

  // ── Item 12.4: device-local block list ──────────────────────────────

  /// The persisted block list (usernames, this device only).
  List<String> get blocked => List<String>.unmodifiable(_blocked);

  bool isBlockedUser(String username) => _blocked.contains(username);

  /// Loads the persisted block list; called once at startup. Best-effort:
  /// without prefs the list simply starts empty.
  Future<void> loadBlocked() async {
    try {
      final loaded = await readBlocked();
      if (_disposed) return;
      _blocked = loaded;
      _notify();
    } catch (_) {
      // Best-effort: no prefs access on this platform.
    }
  }

  /// Blocks [username]; returns true when the list changed.
  Future<bool> blockUser(String username) async {
    try {
      final next = await addBlocked(username);
      if (next == null || _disposed) return false;
      _blocked = next;
      _notify();
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Unblocks [username]; returns true when the list changed.
  Future<bool> unblockUser(String username) async {
    try {
      final next = await removeBlocked(username);
      if (next == null || _disposed) return false;
      _blocked = next;
      _notify();
      return true;
    } catch (_) {
      return false;
    }
  }

  static String _unreadKey(ConversationTarget target) =>
      target.isGroup ? 'group:${target.groupId}' : 'dm:${target.username}';

  // ── Connection ─────────────────────────────────────────────────────────

  /// Opens the socket. Called once at startup; reconnects are automatic.
  void connect() {
    _socket.connect();
    if (Platform.environment['FLUTTER_TEST'] == 'true') return;
    _purgeTimer ??= Timer.periodic(
      const Duration(milliseconds: purge.purgeIntervalMs),
      (_) {
        if (_disposed) return;
        purgeExpired(DateTime.now().millisecondsSinceEpoch);
        // Presence ages users between "Active now" and idle locally; this
        // tick re-renders the roster so the groups stay truthful.
        _notify();
      },
    );
  }

  void _ensureConnected() {
    if (!_socket.isConnected) _socket.connect();
  }

  // ── Auth flows ─────────────────────────────────────────────────────────

  /// Joins as a guest via `user:join`.
  void joinAsGuest(String username) {
    _credentials = _GuestCredentials(username);
    _pendingGuest = username;
    _isLoading = true;
    _ensureConnected();
    _socket.sendUserJoin(
      UserJoinPayload(
        username: username,
        deviceId: DeviceIdentity.getDeviceId(),
        name: DeviceIdentity.deviceName,
      ),
    );
    _notify();
  }

  /// Authenticates via `user:login`. [pin] is omitted when null/empty.
  void login(String username, String password, {String? pin}) {
    final normalized = _normalizePin(pin);
    _credentials = _LoginCredentials(username, password, normalized);
    _isLoading = true;
    _ensureConnected();
    _socket.sendLogin(
      LoginPayload(
        username: username,
        password: password,
        pin: normalized,
        deviceId: DeviceIdentity.getDeviceId(),
        name: DeviceIdentity.deviceName,
      ),
    );
    _notify();
  }

  /// Creates an account via `user:register`. [pin] is optional.
  void register(String username, String password, {String? pin}) {
    final normalized = _normalizePin(pin);
    _credentials = _LoginCredentials(username, password, normalized);
    _isLoading = true;
    _ensureConnected();
    _socket.sendRegister(
      RegisterPayload(
        username: username,
        password: password,
        pin: normalized,
        deviceId: DeviceIdentity.getDeviceId(),
        name: DeviceIdentity.deviceName,
      ),
    );
    _notify();
  }

  /// Clears credentials, drops the E2EE session and all chat state, and
  /// disconnects the socket.
  void logout() {
    _credentials = null;
    _pendingGuest = null;
    // Item 14: logging out also drops the linked-device credential — the
    // next boot must show the auth screen instead of silently re-linking.
    unawaited(LinkedDeviceStore.clear());
    _errorTimer?.cancel();
    _errorTimer = null;
    _stopTypingBurst();
    _clearTypingIndicators();
    unawaited(_cleanupCall());
    unawaited(_cleanupGroupCall());
    // Item 14: revoke this socket's media token server-side BEFORE the
    // disconnect — otherwise the bearer stays valid for the full TTL.
    if (_socket.isConnected) _socket.sendAuthLogout();
    _socket.disconnect();
    _e2ee = E2eeSession();
    _e2ee.onKeyReady = _handleE2eeKeyReady;
    _users.clear();
    _groups.clear();
    _directory.clear();
    _kickTallies.clear();
    _privateByPeer.clear();
    _groupByGroup.clear();
    _pendingPrivate.clear();
    _pendingGroup.clear();
    _unread.clear();
    _unreadCounted.clear();
    _reactions.clear();
    _readUpTo.clear();
    _pollTallies.clear();
    _pollsClosed.clear();
    _groupInvites.clear();
    _joinRequests.clear();
    _typing.clear();
    _profiles.clear();
    _lastSentReceipt.clear();
    _pendingOps.clear();
    _pinned = <String, String>{};
    _dmDisappearing = <String, int>{};
    _mediaToken = null;
    _mediaByFileId.clear();
    _mediaInFlight.clear();
    _avatars.clear();
    // Item 13: the redial list is RAM-only and dies with the session.
    _recentCalls.clear();
    _me = null;
    _selectedPeer = null;
    _selectedGroup = null;
    _error = null;
    _isLoading = false;
    _notify();
  }

  static String? _normalizePin(String? pin) =>
      (pin == null || pin.isEmpty) ? null : pin;

  // ── Conversations ──────────────────────────────────────────────────────

  /// Selects the private conversation with [username] and clears the group
  /// selection (the UI shows one active conversation at a time). Opening
  /// clears the conversation's unread counter and — while the app is
  /// focused — sends the read receipt (C7/C2).
  void selectPeer(String username) {
    _selectedPeer = username;
    _selectedGroup = null;
    _clearUnread('dm:$username');
    final upTo = _computeUpTo(username);
    if (upTo != null && _appFocused) sendReadReceipt(username, upTo);
    _notify();
  }

  /// Selects the group conversation [groupId] and clears the peer
  /// selection; opening clears the group's unread counter (C7).
  void selectGroup(String groupId) {
    _selectedGroup = groupId;
    _selectedPeer = null;
    _clearUnread('group:$groupId');
    _notify();
  }

  /// Clears both selections.
  void clearSelection() {
    _selectedPeer = null;
    _selectedGroup = null;
    _notify();
  }

  /// Sends `group:create`.
  void createGroup(
    String name,
    List<String> members, {
    bool persistent = false,
    String topology = CallTopology.mesh,
  }) {
    _socket.sendGroupCreate(
      GroupCreatePayload(
        name: name,
        members: members,
        persistent: persistent,
        topology: CallTopology.normalize(topology),
      ),
    );
  }

  /// Sends `group:update` (metadata). No optimistic apply: the server relays
  /// full state to every member including the actor (spec A). [name] is
  /// trimmed before the validity check, mirroring the web form.
  void updateGroup(String groupId, String name, String description) {
    if (!canSaveGroupEdit(name, description)) return;
    _socket.sendGroupUpdate(
      GroupUpdatePayload(groupId: groupId, name: name.trim(), description: description),
    );
  }

  /// Item 15.2: self-destruct rules (moderator-only server side). Same
  /// full-state contract as [updateGroup] — both rule fields always travel
  /// together, and `null` clears that rule, so pass both every time.
  void setGroupSelfDestruct(String groupId, {int? destroyAt, int? idleDays}) {
    _socket.sendGroupSelfDestructSet(
      GroupSelfDestructSetPayload(groupId: groupId, destroyAt: destroyAt, idleDays: idleDays),
    );
  }

  /// Optimistically pins/unpins [targetId] in the single slot of the
  /// conversation named by [key], rolling back on `message_rejected`.
  void sendPin(String key, String targetId, bool pin) {
    if (pin) {
      final state = pinTargetState(
        key,
        targetId,
        _allPrivateMessages(),
        _allGroupMessages(),
      );
      if (state != PinTargetState.present) return;
    }
    final previous = _pinned[key];
    _enqueueOp(() {
      _pinned = applyPin(_pinned, key, previous);
      _notify();
    });
    _pinned = applyPin(_pinned, key, pin ? targetId : null);
    _socket.sendPin(
      MessagePinPayload(
        to: key.startsWith('dm:') ? key.substring('dm:'.length) : null,
        groupId: key.startsWith('group:') ? key.substring('group:'.length) : null,
        targetId: targetId,
        pinned: pin,
      ),
    );
    _notify();
  }

  /// Optimistically changes the disappearing timer for the conversation named
  /// by [key], rolling back on `message_rejected`.
  void setDisappearing(String key, int seconds) {
    if (!isPresetSeconds(seconds)) return;
    final target = key.startsWith('group:')
        ? ConversationTarget.group(key.substring('group:'.length))
        : ConversationTarget.dm(key.substring('dm:'.length));
    final previous = timerSecondsOf(_groups, _dmDisappearing, target);
    if (previous == seconds) return;
    _enqueueOp(() {
      _applyDisappearing(key, previous);
      _notify();
    });
    _applyDisappearing(key, seconds);
    _socket.sendDisappearingSet(
      DisappearingSetPayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        seconds: seconds,
      ),
    );
    _notify();
  }

  void promoteMember(String groupId, String username) {
    _socket.sendGroupMemberPromote(GroupTargetPayload(groupId: groupId, username: username));
  }

  void demoteMember(String groupId, String username) {
    _socket.sendGroupMemberDemote(GroupTargetPayload(groupId: groupId, username: username));
  }

  void redactMessage(ConversationTarget target, String targetId) {
    _socket.sendRedact(MessageDeletePayload(
      to: target.isDm ? target.username : null,
      groupId: target.isGroup ? target.groupId : null,
      targetId: targetId,
    ));
  }

  // ── Item 15.1: burn-on-read countdowns ──────────────────────────────
  // Deadlines live in a map keyed by message id so rebuilds and list
  // re-entries never restart the clock: the timer starts on the message's
  // first render and fires exactly once. At expiry the local copy redacts
  // and the existing message:redact event syncs the peer (tombstone +
  // live broadcast).
  final Map<String, ({ConversationTarget target, Timer timer})> _burnTimers = {};

  /// Starts the burn countdown for an incoming message. Idempotent per
  /// message id — a second call for a live timer is a no-op.
  void startBurnCountdown(ConversationTarget target, String messageId, int seconds) {
    if (seconds < kBurnMinSeconds || seconds > kBurnMaxSeconds) return;
    if (_burnTimers.containsKey(messageId)) return;
    final timer = Timer(Duration(seconds: seconds), () {
      _burnTimers.remove(messageId);
      if (_disposed) return;
      final original = _privateById(messageId) ?? _groupById(messageId);
      // Already gone (tombstoned by the peer or purged) → nothing to burn.
      final gone = switch (original) {
        DecryptedMessage(:final deleted) => deleted,
        DecryptedGroupMessage(:final deleted) => deleted,
        _ => true,
      };
      if (gone) return;
      final key = conversationKeyOfMessage(original!);
      final next = clearPinForMessage(_pinned, key, messageId);
      if (!identical(next, _pinned)) _pinned = next;
      _applyDeleted(messageId, true);
      redactMessage(target, messageId);
    });
    _burnTimers[messageId] = (target: target, timer: timer);
  }

  void kickReset(String groupId, String username) {
    _socket.sendKickReset(GroupTargetPayload(groupId: groupId, username: username));
  }

  // ── Item 12: invites, joins, roles, announce, reports ──

  /// Creates an invite: the 32-byte key is generated here, only its
  /// sha256 hash reaches the server, and the built link (with the
  /// plaintext key) is returned for display/share. Null never happens —
  /// kept async for wire symmetry with the web client.
  Future<String> createInvite(
    String groupId, {
    int? expiresMs,
    int? maxUses,
    bool? approval,
  }) async {
    final key = generateInviteKey();
    _socket.sendGroupInviteCreate(
      GroupInviteCreatePayload(
        groupId: groupId,
        keyHash: inviteKeyHash(key),
        expiresMs: expiresMs,
        maxUses: maxUses,
        approval: approval,
      ),
    );
    return buildInviteLink(groupId, key);
  }

  /// Invite metadata for [groupId] (empty until a list arrives).
  List<GroupInviteDto> invitesFor(String groupId) =>
      List<GroupInviteDto>.unmodifiable(_groupInvites[groupId] ?? const []);

  /// Pending join requests for [groupId] (moderator view).
  List<GroupJoinRequestDto> joinRequestsFor(String groupId) =>
      List<GroupJoinRequestDto>.unmodifiable(
        _joinRequests[groupId] ?? const [],
      );

  void listInvites(String groupId) {
    _socket.sendGroupInviteList(GroupInviteListPayload(groupId: groupId));
  }

  void revokeInvite(String groupId, String inviteId) {
    _socket.sendGroupInviteRevoke(
      GroupInviteRevokePayload(groupId: groupId, inviteId: inviteId),
    );
  }

  /// Paste-to-join: parses the link, hashes the key client-side and asks
  /// the server. Returns false when the pasted text is not a link.
  Future<bool> joinGroupViaLink(String rawLink) async {
    final parsed = parseInviteLink(rawLink);
    if (parsed == null) {
      _showError('That invite link is not valid');
      return false;
    }
    _socket.sendGroupJoin(
      GroupJoinPayload(room: parsed.room, keyHash: inviteKeyHash(parsed.key)),
    );
    return true;
  }

  void loadJoinRequests(String groupId) {
    _socket.sendGroupJoinRequests(GroupJoinRequestsPayload(groupId: groupId));
  }

  /// Approve or reject one queued request; the queue refreshes when the
  /// relayed decision lands.
  void decideJoinRequest(String groupId, String username, bool approved) {
    _socket.sendGroupJoinDecide(
      GroupJoinDecidePayload(
        groupId: groupId,
        username: username,
        approved: approved,
      ),
    );
  }

  /// Fixed roles: admin-only on the server; the snapshot comes back over
  /// `group:created`/`group:updated`.
  void setMemberRole(String groupId, String username, String role) {
    _socket.sendGroupMemberRole(
      GroupRoleSetPayload(groupId: groupId, username: username, role: role),
    );
  }

  /// Announce-channel toggle (owner/admin only on the server).
  void setAnnounceOnly(String groupId, bool enabled) {
    _socket.sendGroupAnnounceSet(
      GroupAnnounceSetPayload(groupId: groupId, enabled: enabled),
    );
  }

  /// Sends a hashed abuse report; the ack is generic (no oracle).
  void sendReport(ReportSendPayload payload) {
    _socket.sendReport(payload);
  }

  void _handleInviteListResult(GroupInviteListResultPayload payload) {
    _groupInvites[payload.groupId] = payload.invites;
    _notify();
  }

  void _handleJoinRequested(GroupJoinRequestedPayload payload) {
    final existing = _joinRequests.putIfAbsent(
      payload.groupId,
      () => <GroupJoinRequestDto>[],
    );
    if (existing.any((request) => request.username == payload.username)) return;
    existing.add(
      GroupJoinRequestDto(
        userId: payload.userId,
        username: payload.username,
        inviteId: payload.inviteId,
        requestedAt: DateTime.now().millisecondsSinceEpoch,
      ),
    );
    _notify();
  }

  void _handleJoinRequestsResult(GroupJoinRequestsResultPayload payload) {
    _joinRequests[payload.groupId] = payload.requests;
    _notify();
  }

  void _handleJoinResult(GroupJoinResultPayload payload) {
    // 'member': the group snapshot already carries membership.
    if (payload.status == 'pending') {
      _showError('Join request sent — waiting for moderator approval');
    }
  }

  void _handleJoinError(GroupJoinErrorPayload payload) {
    const reasons = <String, String>{
      'invalid_key': 'That invite link is not valid',
      'expired': 'This invite has expired',
      'revoked': 'This invite was revoked',
      'exhausted': 'This invite has already been used up',
      'full': 'This group is full',
      'rate_limited': 'Too many attempts — wait a minute and try again',
    };
    _showError(reasons[payload.reason] ?? reasons['invalid_key']!);
  }

  void _handleJoinDecided(GroupJoinDecidedPayload payload) {
    _showError(
      payload.approved
          ? 'Your join request was approved'
          : 'Your join request was declined',
    );
  }

  void _handleReportAcked() {
    _showError('Report received');
  }

  /// One sweep of the expiry timer (spec C); exposed for tests with a fake
  /// clock.
  void purgeExpired(int nowMs) {
    final allPrivate = _allPrivateMessages();
    final allGroup = _allGroupMessages();
    final slice = purge.PurgableState(
      messages: allPrivate,
      groupMessages: allGroup,
      unread: Map<String, UnreadEntry>.from(_unread),
      pins: Map<String, String>.from(_pinned),
    );
    final next = purge.purgeExpired(slice, nowMs);
    if (identical(next, slice)) return;
    _unread
      ..clear()
      ..addAll(next.unread);
    _pinned = Map<String, String>.from(next.pins);
    final keptPrivate = next.messages.map((m) => m.id).toSet();
    final keptGroup = next.groupMessages.map((m) => m.id).toSet();
    for (final bucket in _privateByPeer.values) {
      bucket.removeWhere((entry) => !keptPrivate.contains(entry.value.id));
    }
    for (final bucket in _groupByGroup.values) {
      bucket.removeWhere((entry) => !keptGroup.contains(entry.value.id));
    }
    _notify();
  }

  /// Sends `group:member:add` — the server enforces the admin rules.
  void addMember(String groupId, String username) {
    _socket.sendGroupMemberAdd(
      GroupTargetPayload(groupId: groupId, username: username),
    );
  }

  /// Sends `group:member:remove` — the server enforces the admin rules.
  void removeMember(String groupId, String username) {
    _socket.sendGroupMemberRemove(
      GroupTargetPayload(groupId: groupId, username: username),
    );
  }

  /// Sends `group:kick:vote` to vote [username] out of [groupId].
  void kickVote(String groupId, String username) {
    _socket.sendGroupKickVote(
      GroupTargetPayload(groupId: groupId, username: username),
    );
  }

  /// Encrypts a text [body] for [toUsername] inside the canonical v2
  /// envelope (spec C3: always wrapped, reply ref included when set) and
  /// emits `message:send` with a fresh client UUID.
  ///
  /// Waits briefly for the shared key exchange to complete; returns false and
  /// surfaces a friendly error when it does not.
  Future<bool> sendMessage(
    String toUsername,
    String body, {
    Map<String, dynamic>? reply,
    int? burnSeconds,
  }) {
    final exp = expForTimer(
      _effectiveTimerFor(ConversationTarget.dm(toUsername)),
      DateTime.now().millisecondsSinceEpoch,
    );
    return _sendEncrypted(toUsername, wrapTextEnvelope(body, reply, exp, burnSeconds));
  }

  /// Low-level `message:send` for an already-wrapped plaintext (media
  /// descriptors stay unwrapped — the parser branches on `t` first).
  Future<bool> _sendEncrypted(String toUsername, String plaintext) async {
    final me = _me;
    if (me == null || toUsername == me.username) return false;
    // Item 12.4: outbound DMs to a blocked user are refused (group
    // messages still go through — only their inbound copy is dropped).
    if (_blocked.contains(toUsername)) {
      _showError('You blocked $toUsername. Unblock them to send messages.');
      return false;
    }
    try {
      final ready = await _e2ee.waitForSharedKey(
        toUsername,
        timeoutMs: _sharedKeyTimeoutMs,
      );
      if (!ready) {
        _showError('Secure session not ready. Please try again.');
        return false;
      }
      final payload = await _e2ee.encrypt(toUsername, plaintext);
      _enqueueOp(_noopOp);
      _socket.sendMessageSend(
        EncryptedMessagePayload(
          id: generateUuidV4(),
          to: toUsername,
          ciphertext: payload.ciphertext,
          iv: payload.iv,
        ),
      );
      return true;
    } catch (error) {
      debugPrint('Failed to send message: $error');
      _showError('Failed to send message. Please try again.');
      return false;
    }
  }

  /// Text counterpart of [sendMessage]: wraps [body] (with the optional
  /// reply ref) then encrypts per member and emits `group:message:send`.
  Future<bool> sendGroupMessage(
    String groupId,
    String body, {
    Map<String, dynamic>? reply,
  }) {
    final exp = expForTimer(
      _effectiveTimerFor(ConversationTarget.group(groupId)),
      DateTime.now().millisecondsSinceEpoch,
    );
    return _sendGroupEncrypted(groupId, wrapTextEnvelope(body, reply, exp));
  }

  /// Encrypts [plaintext] for every group member we share a key with and
  /// emits `group:message:send`.
  ///
  /// Our own copy is always included (via the self key) so our echoed message
  /// decrypts locally, mirroring the web client.
  Future<bool> _sendGroupEncrypted(String groupId, String plaintext) async {
    final me = _me;
    final groupIndex = _groups.indexWhere((g) => g.groupId == groupId);
    if (me == null || groupIndex == -1) return false;
    final group = _groups[groupIndex];

    try {
      // Ensure we can decrypt our own echoed group message.
      await _e2ee.ensureSelfKey(me.username);

      final ciphertexts = <GroupCiphertext>[];
      for (final member in group.members) {
        if (!_e2ee.hasSharedKey(member.username)) continue;
        try {
          final payload = await _e2ee.encrypt(member.username, plaintext);
          ciphertexts.add(
            GroupCiphertext(
              to: member.username,
              ciphertext: payload.ciphertext,
              iv: payload.iv,
            ),
          );
        } catch (_) {
          if (member.username == me.username) {
            _showError('Failed to encrypt group message. Please try again.');
            return false;
          }
        }
      }

      if (ciphertexts.isEmpty) {
        _showError('Secure session not ready. Please try again.');
        return false;
      }

      _enqueueOp(_noopOp);
      _socket.sendGroupMessage(
        GroupEncryptedPayload(
          id: generateUuidV4(),
          groupId: groupId,
          ciphertexts: ciphertexts,
        ),
      );
      return true;
    } catch (error) {
      debugPrint('Failed to send message: $error');
      _showError('Failed to send message. Please try again.');
      return false;
    }
  }

  // ── Media ──────────────────────────────────────────────────────────────

  /// Plaintext chunk size for large uploads (mirrors backend
  /// `UPLOAD_CHUNK_SIZE`; the wire chunk adds the 16-byte GCM tag).
  static const int uploadChunkSize = 4 * 1024 * 1024;

  static const Set<String> _mediaMimeAllowlist = <String>{
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'audio/mp4',
    'audio/webm',
    'audio/mpeg',
  };

  void _handleMediaToken(MediaTokenPayload payload) {
    _mediaToken = payload.token;
    _notify();
  }

  /// Prepares and uploads a private attachment, then sends the descriptor
  /// envelope through the low-level send path. Single-file convenience
  /// wrapper around [sendMediaFiles] (item 11.1).
  Future<bool> sendMediaMessage(
    String toUsername,
    Uint8List bytes, {
    required String mime,
    String? name,
    num? duration,
  }) {
    return sendMediaFiles(
      <StagedAttachment>[(bytes: bytes, mime: mime, name: name, duration: duration)],
      ConversationTarget.dm(toUsername),
    );
  }

  /// Group counterpart of [sendMediaMessage]; the envelope is encrypted per
  /// member by the group send path and the file is uploaded exactly once.
  Future<bool> sendGroupMediaMessage(
    String groupId,
    Uint8List bytes, {
    required String mime,
    String? name,
    num? duration,
  }) {
    return sendMediaFiles(
      <StagedAttachment>[(bytes: bytes, mime: mime, name: name, duration: duration)],
      ConversationTarget.group(groupId),
    );
  }

  /// Item 11.1: uploads 1–10 staged attachments (validated, scrubbed,
  /// encrypted, chunked when large) and sends one envelope — the first
  /// descriptor is primary, the rest ride in `al`, the optional caption in
  /// `cap`, all inside the ciphertext. Group targets attach the `?room=`
  /// claim; DMs stay unattributed (11.4). Contract order per file:
  /// validate → scrub → size → encrypt → upload → envelope → send.
  Future<bool> sendMediaFiles(
    List<StagedAttachment> files,
    ConversationTarget target, {
    String? caption,
  }) async {
    if (files.isEmpty || files.length > maxAlbumAttachments) {
      _showError('You can attach up to $maxAlbumAttachments files.');
      return false;
    }
    // Contract order: validate every file first (mime/size errors win over
    // transport errors), then connect, then scrub + encrypt + upload.
    for (final file in files) {
      final isFile = isFileMime(file.mime);
      if (!isFile && !_mediaMimeAllowlist.contains(file.mime)) {
        _showError('Unsupported file type.');
        return false;
      }
      if (file.bytes.isEmpty) {
        _showError('Could not process that file.');
        return false;
      }
      final sizeCap = sizeCapForMime(file.mime);
      if (file.bytes.length > sizeCap) {
        _showError(
          isFile ? 'File is too large (100 MB max).' : 'File is too large (16 MB max).',
        );
        return false;
      }
    }
    final mediaClient = _mediaClient;
    final token = _mediaToken;
    if (mediaClient == null || token == null) {
      _showError('Not connected. Please try again.');
      return false;
    }
    final room = target.isGroup ? target.groupId : null;

    final descriptors = <Map<String, Object?>>[];
    for (final file in files) {
      final mime = file.mime;

      Uint8List content;
      int? width;
      int? height;
      if (mime.startsWith('image/')) {
        final stripped = stripImageMetadata(file.bytes, mime);
        if (stripped == null) {
          _showError('Could not process that file.');
          return false;
        }
        content = stripped;
        final dimensions = await readImageSize(content);
        if (dimensions == null) {
          _showError('Could not process that file.');
          return false;
        }
        width = dimensions.w;
        height = dimensions.h;
      } else {
        // Item 11.2: scrub before encrypt — failure rejects the send.
        final scrubbed = scrubPayload(file.bytes, mime);
        if (scrubbed == null) {
          _showError('Could not remove metadata from this file. Please try another file.');
          return false;
        }
        content = scrubbed;
      }

      final fileId = generateMediaId();
      final key = randomBytes32();
      final iv = randomIv12();
      final sealed = _sealForUpload(content, key, iv);
      try {
        await _uploadCiphertext(
          mediaClient,
          fileId: fileId,
          sealed: sealed,
          token: token,
          room: room,
        );
      } on MediaUploadException catch (error) {
        _showError(error.message);
        return false;
      } catch (_) {
        _showError('Upload failed. Please try again.');
        return false;
      }

      final descriptor = <String, Object?>{
        't': 'media',
        'v': 1,
        'fileId': fileId,
        'key': base64Encode(key),
        'iv': base64Encode(iv),
        'sha256': sha256Base64(sealed.ciphertext),
        'mime': mime,
        'size': content.length,
      };
      if (width != null) descriptor['w'] = width;
      if (height != null) descriptor['h'] = height;
      final duration = file.duration;
      if (duration != null && duration > 0 && duration <= 300) {
        // Voice notes carry their length in seconds (spec B2 `d`).
        descriptor['d'] = duration.toDouble();
      }
      if (sealed.n != null) descriptor['n'] = sealed.n;
      if (sealed.cs != null) descriptor['cs'] = sealed.cs;
      final normalizedName = _normalizeMediaName(file.name);
      if (normalizedName != null) descriptor['name'] = normalizedName;
      descriptors.add(descriptor);
    }

    final envelope = <String, Object?>{...descriptors.first};
    final trimmedCaption = caption?.trim();
    if (trimmedCaption != null && trimmedCaption.isNotEmpty) {
      envelope['cap'] = trimmedCaption.length > maxCaptionLength
          ? trimmedCaption.substring(0, maxCaptionLength)
          : trimmedCaption;
    }
    if (descriptors.length > 1) {
      envelope['al'] = descriptors.skip(1).toList(growable: false);
    }
    final exp = expForTimer(
      _effectiveTimerFor(target),
      DateTime.now().millisecondsSinceEpoch,
    );
    if (exp != null) envelope['exp'] = exp;
    final encoded = jsonEncode(envelope);
    return target.isGroup
        ? await _sendGroupEncrypted(target.groupId!, encoded)
        : await _sendEncrypted(target.username!, encoded);
  }

  /// Encrypts [content] for upload: single-shot when it fits one chunk,
  /// otherwise `n` independently sealed parts (nonce = iv XOR the LE32
  /// chunk index — the exact sequence the web client derives).
  static ({Uint8List ciphertext, int? n, int? cs}) _sealForUpload(
    Uint8List content,
    Uint8List key,
    Uint8List iv,
  ) {
    if (content.length <= uploadChunkSize) {
      return (ciphertext: encryptBytes(content, key, iv), n: null, cs: null);
    }
    const cs = uploadChunkSize;
    final n = (content.length + cs - 1) ~/ cs;
    final out = BytesBuilder();
    for (var index = 0; index < n; index++) {
      final start = index * cs;
      final end = math.min(content.length, start + cs);
      out.add(
        encryptBytes(Uint8List.sublistView(content, start, end), key, chunkNonce(iv, index)),
      );
    }
    return (ciphertext: out.toBytes(), n: n, cs: cs);
  }

  /// Uploads every ciphertext part with resume: on any interruption the
  /// client asks `status` what the server holds and re-sends only the
  /// gaps. The server never sees plaintext; parts are reusable ciphertext.
  Future<void> _uploadCiphertext(
    MediaClient client, {
    required String fileId,
    required ({Uint8List ciphertext, int? n, int? cs}) sealed,
    required String token,
    required String? room,
  }) async {
    final n = sealed.n;
    final cs = sealed.cs;
    if (n == null || cs == null || n <= 1) {
      final ok = await client.upload(
        fileId: fileId,
        ciphertext: sealed.ciphertext,
        token: token,
        room: room,
      );
      if (!ok) throw const MediaUploadException('Upload failed. Please try again.');
      return;
    }
    final wireChunk = cs + 16; // per-part GCM tag
    final plan = <String, String>{
      'X-Upload-Total': '${sealed.ciphertext.length}',
      'X-Upload-Chunks': '$n',
      'X-Upload-Chunk-Size': '$wireChunk',
    };
    final all = List<int>.generate(n, (index) => index);
    // Server-reported gaps: only parts the server does NOT hold are sent
    // (an inverted computation here would re-send landed parts forever).
    List<int> gaps(List<int>? landed) => landed == null
        ? all
        : <int>[for (final i in all) if (!landed.contains(i)) i];
    var missing = all;
    for (var attempt = 0; attempt < 3; attempt++) {
      var interrupted = false;
      for (final index in missing) {
        final start = index * wireChunk;
        final end = index == n - 1 ? sealed.ciphertext.length : start + wireChunk;
        final stored = await client.putPart(
          fileId: fileId,
          index: index,
          part: Uint8List.sublistView(sealed.ciphertext, start, end),
          token: token,
          // Contract: the plan headers ride the first part only.
          planHeaders: index == 0 ? plan : const <String, String>{},
          room: room,
        );
        if (stored != 'stored') {
          interrupted = true;
          break;
        }
      }
      if (!interrupted) {
        final commit = await client.commit(fileId: fileId, token: token, room: room);
        if (commit == 'ok') return;
        // `'incomplete'` and `'network'` both fall through to a status
        // re-check below before anything is re-sent.
      }
      await Future<void>.delayed(Duration(milliseconds: 150 * (attempt + 1)));
      missing = gaps(await client.fetchParts(fileId: fileId, token: token));
    }
    throw const MediaUploadException('Upload failed. Please try again.');
  }

  /// Basename with control characters removed, truncated to 120 chars;
  /// null when nothing usable remains (the descriptor then omits `name`).
  static String? _normalizeMediaName(String? name) {
    if (name == null) return null;
    var base = name;
    final slash = base.lastIndexOf(RegExp(r'[/\\]'));
    if (slash != -1) base = base.substring(slash + 1);

    final cleaned = StringBuffer();
    for (final rune in base.runes) {
      if (rune < 0x20 || (rune >= 0x7F && rune <= 0x9F)) continue;
      cleaned.writeCharCode(rune);
    }
    var result = cleaned.toString();
    if (result.isEmpty) return null;
    if (result.length > 120) {
      result = result.substring(0, 120);
      final last = result.codeUnitAt(result.length - 1);
      if (last >= 0xD800 && last <= 0xDBFF) {
        result = result.substring(0, 119);
      }
    }
    return result;
  }

  /// Fetches, verifies and decrypts one attachment, cached per `fileId` for
  /// the session (ready/expired/integrity results; auth and network failures
  /// stay uncached so a later render can retry). [descriptor] is never
  /// decrypted into bytes before its ciphertext hash matches.
  Future<MediaFetchResult> loadMedia(MediaDescriptor descriptor) {
    final cached = _mediaByFileId[descriptor.fileId];
    if (cached != null) return Future<MediaFetchResult>.value(cached);
    final pending = _mediaInFlight[descriptor.fileId];
    if (pending != null) return pending;

    final future = _fetchMedia(descriptor);
    _mediaInFlight[descriptor.fileId] = future;
    unawaited(
      future.whenComplete(() {
        if (identical(_mediaInFlight[descriptor.fileId], future)) {
          _mediaInFlight.remove(descriptor.fileId);
        }
      }),
    );
    return future;
  }

  Future<MediaFetchResult> _fetchMedia(MediaDescriptor descriptor) async {
    final mediaClient = _mediaClient;
    final token = _mediaToken;
    if (mediaClient == null || token == null) {
      // Bubble-local state only: a missing token never toasts.
      return const MediaFetchResult.error();
    }

    final fetched = await mediaClient.download(
      fileId: descriptor.fileId,
      token: token,
    );
    if (fetched.status == 'expired') {
      _mediaByFileId[descriptor.fileId] = fetched;
      return fetched;
    }
    final ciphertext = fetched.bytes;
    if (fetched.status != 'ready' || ciphertext == null) {
      return const MediaFetchResult.error();
    }

    if (sha256Base64(ciphertext) != descriptor.sha256) {
      return _cacheFailure(descriptor.fileId);
    }
    try {
      // Chunked descriptors (n > 1) were sealed part-by-part with derived
      // nonces; single-shot descriptors decrypt whole with the base iv.
      final key = base64Decode(descriptor.key);
      final iv = base64Decode(descriptor.iv);
      final plain = descriptor.n != null &&
              descriptor.cs != null &&
              descriptor.n! > 1
          ? _decryptChunked(ciphertext, descriptor, key, iv)
          : decryptBytes(ciphertext, key, iv);
      final result = MediaFetchResult.ready(plain);
      _mediaByFileId[descriptor.fileId] = result;
      return result;
    } catch (_) {
      return _cacheFailure(descriptor.fileId);
    }
  }

  /// Reassembles + decrypts the `n` independently sealed parts. The
  /// whole-blob sha256 was already verified above, so structure errors
  /// here mean a malformed descriptor — fail closed.
  static Uint8List _decryptChunked(
    Uint8List ciphertext,
    MediaDescriptor descriptor,
    Uint8List key,
    Uint8List iv,
  ) {
    final n = descriptor.n!;
    final cs = descriptor.cs!;
    final wireChunk = cs + 16;
    final lastPlain = descriptor.size - (n - 1) * cs;
    final expectedTotal = (n - 1) * wireChunk + lastPlain + 16;
    if (lastPlain <= 0 || lastPlain > cs || ciphertext.length != expectedTotal) {
      throw StateError('bad chunk layout');
    }
    final out = BytesBuilder();
    for (var index = 0; index < n; index++) {
      final start = index * wireChunk;
      final end = index == n - 1 ? ciphertext.length : start + wireChunk;
      out.add(
        decryptBytes(
          Uint8List.sublistView(ciphertext, start, end),
          key,
          chunkNonce(iv, index),
        ),
      );
    }
    final plain = out.toBytes();
    if (plain.length != descriptor.size) throw StateError('assembled size mismatch');
    return plain;
  }

  MediaFetchResult _cacheFailure(String fileId) {
    const failure = MediaFetchResult.error();
    _mediaByFileId[fileId] = failure;
    return failure;
  }

  // ── Polls (spec B) ─────────────────────────────────────────────────────

  /// Sends a poll in the canonical `{t:'poll', q, o, m?, c?}` envelope
  /// through the normal `message:send` path; invalid definitions send
  /// nothing (B1 / Item 12.3).
  Future<bool> sendPoll(
    String toUsername,
    String question,
    List<String> options, {
    String mode = 'single',
    List<int>? correct,
  }) {
    final exp = expForTimer(
      _effectiveTimerFor(ConversationTarget.dm(toUsername)),
      DateTime.now().millisecondsSinceEpoch,
    );
    final envelope = wrapPollEnvelope(question, options, exp, mode, correct);
    if (envelope == null) return Future<bool>.value(false);
    return _sendEncrypted(toUsername, envelope);
  }

  /// Group counterpart of [sendPoll].
  Future<bool> sendGroupPoll(
    String groupId,
    String question,
    List<String> options, {
    String mode = 'single',
    List<int>? correct,
  }) {
    final exp = expForTimer(
      _effectiveTimerFor(ConversationTarget.group(groupId)),
      DateTime.now().millisecondsSinceEpoch,
    );
    final envelope = wrapPollEnvelope(question, options, exp, mode, correct);
    if (envelope == null) return Future<bool>.value(false);
    return _sendGroupEncrypted(groupId, envelope);
  }

  /// Optimistically records our ballot on [pollId] and emits `poll:vote`
  /// (B3 / Item 12.3); a `message_rejected` restores the previous choice.
  /// Unknown or tombstoned polls, invalid ballot shapes and closed polls
  /// are refused.
  void votePoll(ConversationTarget target, String pollId, PollBallot ballot) {
    final me = _me;
    if (me == null) return;
    final context = _pollContext(pollId);
    final poll = context?.poll;
    if (context == null || poll == null || context.deleted) return;
    final mode = poll.mode;
    if (!validateBallot(mode, poll.options.length, ballot)) return;
    if (_pollsClosed.contains(pollId)) return;

    final previous = _pollTallies[pollId]?[me.username];
    _enqueueOp(() => _setPollVote(pollId, me.username, previous));
    _setPollVote(pollId, me.username, ballot);
    _socket.sendPollVote(
      PollVotePayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        pollId: pollId,
        option: mode == 'multi' || mode == 'ranked'
            ? null
            : (ballot as int),
        options: mode == 'multi'
            ? (ballot as List).cast<int>()
            : null,
        order: mode == 'ranked' ? (ballot as List).cast<int>() : null,
      ),
    );
  }

  /// Optimistically closes our own poll and emits `poll:close` (B3);
  /// a `message_rejected` reopens it locally. Closing is author-only on
  /// the client — the server relays blindly.
  void closePoll(ConversationTarget target, String pollId) {
    final me = _me;
    if (me == null) return;
    final context = _pollContext(pollId);
    if (context == null || context.poll == null || context.deleted) return;
    if (!context.isOwn || context.fromUsername != me.username) return;
    if (_pollsClosed.contains(pollId)) return;

    _enqueueOp(() => _setPollClosed(pollId, false));
    _setPollClosed(pollId, true);
    _socket.sendPollClose(
      PollClosePayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        pollId: pollId,
      ),
    );
  }

  /// The poll-bearing message with [pollId] across both stores, reduced to
  /// the fields the vote/close guards need; null when unknown.
  ({PollDefinition? poll, bool deleted, String fromUsername, bool isOwn})?
  _pollContext(String pollId) {
    final Object? message = _privateById(pollId) ?? _groupById(pollId);
    return switch (message) {
      DecryptedMessage(:final poll, :final deleted, :final fromUsername, :final isOwn) => (
        poll: poll,
        deleted: deleted,
        fromUsername: fromUsername,
        isOwn: isOwn,
      ),
      DecryptedGroupMessage(:final poll, :final deleted, :final fromUsername, :final isOwn) => (
        poll: poll,
        deleted: deleted,
        fromUsername: fromUsername,
        isOwn: isOwn,
      ),
      _ => null,
    };
  }

  /// Applies one ballot: a null removes the voter's previous choice
  /// (rollback), otherwise the last write wins (B3).
  void _setPollVote(String pollId, String username, PollBallot? ballot) {
    if (ballot == null) {
      final tallies = _pollTallies[pollId];
      if (tallies == null || tallies.remove(username) == null) return;
      _notify();
      return;
    }
    final tallies =
        _pollTallies.putIfAbsent(pollId, () => <String, PollBallot>{});
    if (tallies[username] == ballot) return;
    tallies[username] = ballot;
    _notify();
  }

  /// Flips the closed flag; repeated states are no-ops (idempotent, B3).
  void _setPollClosed(String pollId, bool closed) {
    if (_pollsClosed.contains(pollId) == closed) return;
    if (closed) {
      _pollsClosed.add(pollId);
    } else {
      _pollsClosed.remove(pollId);
    }
    _notify();
  }

  /// `poll:voted` relay — every validity rule is re-checked locally because
  /// the server relays blindly (B3 / Item 12.3).
  void _handlePollVoted(PollVotedPayload payload) {
    final context = _pollContext(payload.pollId);
    final poll = context?.poll;
    if (context == null || poll == null || context.deleted) return;
    if (_pollsClosed.contains(payload.pollId)) return;
    // Our own vote was applied optimistically before the relay excluded us.
    if (payload.u == _me?.username) return;
    final mode = poll.mode;
    final ballot = pollBallotFromWire(mode, payload.ballotJson);
    if (ballot == null) return;
    if (!validateBallot(mode, poll.options.length, ballot)) return;
    _setPollVote(payload.pollId, payload.u, ballot);
  }

  /// `poll:closed` relay — only the poll author's close is applied (B3).
  void _handlePollClosed(PollClosedPayload payload) {
    final context = _pollContext(payload.pollId);
    if (context == null || context.poll == null || context.deleted) return;
    if (payload.u != context.fromUsername) return;
    _setPollClosed(payload.pollId, true);
  }

  // ── Tier-3 handlers ───────────────────────────────────────────────────

  void _handleGroupUpdated(GroupUpdatedPayload payload) {
    final next = applyGroupUpdated(_groups, payload);
    if (!identical(next, _groups)) _groups = next;
    _notify();
  }

  /// Item 15.2: `group:selfdestruct:changed` — both rules replaced on every
  /// member's copy of the group (full state, actor included); no optimistic
  /// apply, exactly like [_handleGroupUpdated].
  void _handleGroupSelfDestructChanged(GroupSelfDestructChangedPayload payload) {
    final next = applyGroupSelfDestruct(_groups, payload);
    if (identical(next, _groups)) return;
    _groups = next;
    _notify();
  }

  /// Item 15.2: `group:deleted` — the server's sweeper purged the room, so
  /// every local trace goes with it: the group row, its timeline, the kick
  /// tally, invites/join requests, the unread count, the pin and the typing
  /// stamp. Group messages are pairwise ciphertext, there is no group key
  /// store to wipe.
  void _handleGroupDeleted(GroupDeletedPayload payload) {
    final key = 'group:${payload.groupId}';
    final index = _groups.indexWhere((group) => group.groupId == payload.groupId);
    final name = index == -1 ? null : _groups[index].name;
    if (index != -1) _groups.removeAt(index);
    _groupByGroup.remove(payload.groupId);
    _kickTallies.remove(payload.groupId);
    _groupInvites.remove(payload.groupId);
    _joinRequests.remove(payload.groupId);
    _unread.remove(key);
    _typing.remove(key);
    _pinned = Map<String, String>.of(_pinned)..remove(key);
    if (_selectedGroup == payload.groupId) _selectedGroup = null;
    _notify();
    _showError('${name ?? 'The room'} has self-destructed.');
  }

  void _handleNotifPrefsResult(NotifPrefsResultPayload payload) {
    if (payload.conversationKey == 'global') {
      _notifMuted = payload.muted;
      _notify();
    }
  }

  void _handleStarredResult(StarredResultPayload payload) {
    _starredIds
      ..clear()
      ..addAll(payload.ids);
    _notify();
  }

  void _handleGroupHistoryResult(GroupHistoryResultPayload payload) {
    for (final wire in payload.messages) {
      _handleGroupMessage(wire);
    }
  }

  void _handleMessagePinned(MessagePinnedPayload payload) {
    final key = relayKeyFor(
      u: payload.u,
      to: payload.to,
      groupId: payload.groupId,
      myUsername: _me?.username,
    );
    if (key == null) return;
    final targetState = pinTargetState(
      key,
      payload.targetId,
      _allPrivateMessages(),
      _allGroupMessages(),
    );
    final next = applyPin(
      _pinned,
      key,
      payload.pinned ? payload.targetId : null,
      targetState: targetState,
    );
    if (!identical(next, _pinned)) _pinned = next;
    _notify();
  }

  void _handleDisappearingChanged(DisappearingChangedPayload payload) {
    final key = relayKeyFor(
      u: payload.u,
      to: payload.to,
      groupId: payload.groupId,
      myUsername: _me?.username,
    );
    if (key == null) return;
    _applyDisappearing(key, payload.seconds);
    _notify();
  }

  void _handleNotice(NoticePayload payload) {
    if (payload.message.isEmpty) return;
    _showError(payload.message);
  }

  // ── Calls (Tier-8a) ────────────────────────────────────────────────────
  //
  // Signaling is relay-only on the server and mirrors the web client's
  // `ChatContext` handlers one-for-one: offer → incoming, answer → connected,
  // candidates buffered until a remote description exists, end/reject → idle.

  CallState get callState => _callState;

  /// Username of the peer in the current call, or null while idle.
  String? get callPeer => _callPeer;

  /// Media handle for the in-call overlay; null while no call is up.
  CallTransport? get callTransport => _call;

  AudioSettings get audioSettings => _audioSettings;

  bool get notifMuted => _notifMuted;

  void setNotifMuted(bool muted) {
    _notifMuted = muted;
    _socket.sendNotifPrefsSet(
      NotifPrefsSetPayload(
        conversationKey: 'global',
        muted: muted,
        mentionOnly: false,
      ),
    );
    _notify();
  }

  /// Privacy-only mode (per device): conversations without an explicit
  /// timer send with the 24h default. Part of the privacy dial - one
  /// toggle in either direction, no hidden defaults.
  bool get privacyOnly => _privacyOnly;

  /// Switches this device between durable default and ephemeral default;
  /// persisted best-effort and mirrored to the screenshot-blocking window
  /// flag where the platform allows it.
  void setPrivacyOnly(bool value) {
    if (_privacyOnly == value) return;
    _privacyTouched = true;
    _privacyOnly = value;
    unawaited(_ignoreErrors(_persistPrivacyMode(value)));
    unawaited(SecureScreen.set(value));
    _notify();
  }

  Future<void> _persistPrivacyMode(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('privacy_mode', value);
  }

  /// Best-effort initial load. A toggle made while the read is still in
  /// flight wins over the stored value so the switch never flickers back.
  Future<void> _loadPrivacyMode() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final loaded = prefs.getBool('privacy_mode') ?? false;
      if (_privacyTouched || loaded == _privacyOnly) return;
      _privacyOnly = loaded;
      if (loaded) await SecureScreen.set(true);
      _notify();
    } catch (_) {
      // Best-effort: without prefs the dial simply starts off.
    }
  }

  Set<String> get starredIds => Set<String>.unmodifiable(_starredIds);

  void starMessage(String messageId, String conversationKey, bool starred) {
    _socket.sendStarMessage(
      MessageStarPayload(
        messageId: messageId,
        conversationKey: conversationKey,
        starred: starred,
      ),
    );
    if (starred) {
      _starredIds.add(messageId);
    } else {
      _starredIds.remove(messageId);
    }
    _notify();
  }

  void loadStarred() {
    _socket.sendStarredList();
  }

  /// Replaces the audio preferences, persists them and live-applies to an
  /// active 1:1 call (constraints + bitrate).
  void toggleCallMute() {
    _callMuted = !_callMuted;
    _applyMicEnabled();
    _notify();
  }

  /// Toggles the local camera on the active call — 1:1 (the call's own
  /// capture stream) or group (the shared mesh capture / the SFU room).
  void toggleCallVideo() {
    _callVideoOff = !_callVideoOff;
    _applyVideoEnabled();
    _notify();
  }

  Future<void> toggleSpeaker() async {
    _speakerOn = !_speakerOn;
    try {
      await webrtc.Helper.setSpeakerphoneOn(_speakerOn);
    } catch (_) {
      // Best-effort; platform may not support it.
    }
    _notify();
  }

  void setPttHeld(bool held) {
    _pttHeld = held;
    _applyMicEnabled();
    _notify();
  }

  void _applyMicEnabled() {
    final enabled = (!_callMuted) || _pttHeld;
    _call?.setMicEnabled(enabled);
    // Item 13: the group control bar reuses the same mute flag — mesh
    // shares one capture, SFU rooms toggle the published microphone.
    _groupCallCapture?.setMicEnabled(enabled);
    final sfu = _sfu;
    if (sfu != null) unawaited(sfu.setMicrophoneEnabled(enabled));
  }

  /// Pushes the camera toggle onto whichever media path is live. Mesh group
  /// calls share one capture stream, so flipping it there reaches every peer
  /// connection at once.
  void _applyVideoEnabled() {
    final enabled = !_callVideoOff;
    _call?.setVideoEnabled(enabled);
    _groupCallCapture?.setVideoEnabled(enabled);
    final sfu = _sfu;
    if (sfu != null) unawaited(sfu.setVideoEnabled(enabled));
  }

  /// Persists the chosen input device and hot-swaps it into the live call
  /// (decision 6): mesh `replaceTrack` on every sender, SFU re-publish with
  /// the device in its capture options — no wire signal either way. Video
  /// swaps are refused while sharing: the screen track owns the sender.
  /// Returns false when a live swap was attempted and failed.
  Future<bool> setInputDevice(String kind, String? deviceId) async {
    final id = (deviceId == null || deviceId.isEmpty) ? null : deviceId;
    _audioSettings = sanitizeAudioSettings(
      kind == 'audio'
          ? _audioSettings.copyWith(inputDeviceId: id, clearInput: id == null)
          : _audioSettings.copyWith(cameraDeviceId: id, clearCamera: id == null),
    );
    await AudioSettingsStore.save(_audioSettings);
    _notify();

    // Desktop routes the mic globally; apply immediately (no-op elsewhere).
    if (kind == 'audio') unawaited(selectCallInputDevice(id));

    // Nothing live yet — the saved id applies at the next capture.
    final call = _call;
    final sfu = _sfu;
    final capture = _groupCallCapture;
    if (call == null && sfu == null && capture == null) return true;

    // The screen track owns the video sender while a share is live.
    if (kind == 'video' && (_callSharing || _groupSharing)) return false;

    final wasEnabled =
        kind == 'audio' ? (!_callMuted || _pttHeld) : !_callVideoOff;
    if (call != null && _callState != CallState.idle) {
      return _swapMeshInputDevice(
        call,
        <CallTransport>[call],
        kind,
        id ?? '',
        wasEnabled,
      );
    }
    if (sfu != null) return sfu.setInputDevice(kind, id ?? '');
    if (capture != null) {
      return _swapMeshInputDevice(
        capture,
        _groupCallTransports.values.toList(),
        kind,
        id ?? '',
        wasEnabled,
      );
    }
    return true;
  }

  /// Swaps one input device across a mesh capture: fresh track in the
  /// local stream, then `replaceTrack` on every sender in [senders],
  /// preserving the mute/camera state and stopping the displaced track.
  Future<bool> _swapMeshInputDevice(
    CallTransport capture,
    List<CallTransport> senders,
    String kind,
    String deviceId,
    bool wasEnabled,
  ) async {
    webrtc.MediaStreamTrack track;
    try {
      track = await capture.acquireInputTrack(kind, deviceId);
    } catch (_) {
      return false; // denied or unplugged — keep the current device
    }
    track.enabled = wasEnabled;
    final stream = capture.localStream;
    webrtc.MediaStreamTrack? previous;
    if (stream != null) {
      final current =
          kind == 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
      previous = current.firstOrNull;
      if (previous != null) {
        try {
          await stream.removeTrack(previous);
        } catch (_) {
          // Stream already torn down mid-swap.
        }
      }
      try {
        await stream.addTrack(track);
      } catch (_) {
        // Stream already torn down mid-swap.
      }
    }
    for (final transport in senders) {
      try {
        if (kind == 'audio') {
          await transport.replaceAudioTrack(track);
        } else {
          await transport.replaceVideoTrack(track);
        }
      } catch (_) {
        // A peer whose connection just closed fails here; the rest swap.
      }
    }
    if (previous != null) {
      try {
        await previous.stop();
      } catch (_) {
        // Already ended.
      }
    }
    if (kind == 'video') {
      if (identical(capture, _call)) {
        unawaited(_refreshLocalPreview());
      } else {
        unawaited(_refreshGroupPreview());
      }
    }
    return true;
  }

  /// Flips the 1:1 share (start when idle, stop while live).
  Future<void> toggleCallShare() async {
    if (_callSharing) {
      await stopCallShare();
    } else {
      await startCallShare();
    }
  }

  /// Flips the group share (mesh replaceTrack or SFU publication).
  Future<void> toggleGroupShare() async {
    if (_groupSharing) {
      await stopGroupShare();
    } else {
      await startGroupShare();
    }
  }

  Future<void> updateAudioSettings(AudioSettings next) async {
    final sanitized = sanitizeAudioSettings(next);
    _audioSettings = sanitized;
    await AudioSettingsStore.save(sanitized);
    _notify();

    // Desktop routes per-device globally; apply immediately so a live call
    // follows the change (no-op on web/mobile).
    unawaited(selectCallInputDevice(sanitized.inputDeviceId));
    unawaited(selectCallOutputDevice(sanitized.outputDeviceId));

    final transport = _call;
    if (transport == null) return;
    final track = transport.localStream?.getAudioTracks().firstOrNull;
    if (track != null) {
      try {
        await track.applyConstraints(constraintsFor(sanitized));
      } catch (_) {
        // Constraints can be rejected by the platform; keep the call alive.
      }
    }
    try {
      await transport.applyBitrate(sanitized.bitrate);
    } catch (_) {
      // Best-effort; the next call picks up the new value.
    }
  }

  /// Applies saved device routing (desktop) and returns the audio
  /// constraints for the capture that follows.
  Future<Map<String, dynamic>> _prepareAudioCapture() async {
    await selectCallInputDevice(_audioSettings.inputDeviceId);
    await selectCallOutputDevice(_audioSettings.outputDeviceId);
    return constraintsFor(_audioSettings);
  }

  /// Dials [peer]: captures local media, builds the offer and sends it.
  ///
  /// No-op while another call is active — the signaling channel carries one
  /// call per peer pair at a time.
  Future<void> startCall(String peer) async {
    if (_callState != CallState.idle || peer.isEmpty) return;
    if (_groupCallState != GroupCallState.idle) {
      _showError('End your current call first.');
      return;
    }

    final transport = _callTransportFactory();
    _call = transport;
    _callState = CallState.calling;
    _callPeer = peer;
    _callRemoteDescriptionSet = false;
    _pendingOfferSdp = null;
    _pendingIce.clear();
    _callMuted = false;
    _callVideoOff = false;
    _pttHeld = false;
    _speakerOn = false;
    // Item 13: every call starts with a clean transcript, hand pair and
    // share state (redial history deliberately survives).
    _callChat.clear();
    _callHand = callHandDown;
    _callSharing = false;
    _callShareStream = null;
    _callPeerSharing = false;
    _localPreview = null;
    _notify();

    try {
      await transport.getUserMedia(
        audio: true,
        video: true,
        audioConstraints: await _prepareAudioCapture(),
        videoConstraints: videoConstraintsFor(_audioSettings),
      );
      unawaited(_refreshLocalPreview());
      await transport.createPeerConnection(
        onIceCandidate: (candidateJson) {
          if (!identical(_call, transport)) return;
          _socket.sendCallIce(
            CallIcePayload(to: peer, candidate: candidateJson),
          );
        },
        onTrack: _notify,
        onConnectionStateChange: (state) =>
            _handleCallConnectionState(transport, state),
        onShareState: (sharing) {
          if (!identical(_call, transport)) return;
          if (_callPeerSharing == sharing) return;
          _callPeerSharing = sharing;
          _notify();
        },
        shareState: () => _callSharing,
      );
      await transport.addTracks();
      await transport.applyBitrate(_audioSettings.bitrate);
      final offer = await transport.createOffer();
      await transport.setLocalDescription('offer', offer);
      // The call may have been hung up while the offer was negotiated.
      if (!identical(_call, transport)) return;
      _socket.sendCallOffer(CallOfferPayload(to: peer, sdp: offer));
    } catch (_) {
      if (!identical(_call, transport)) return;
      await _cleanupCall();
      _showError('Could not start the call.');
    }
  }

  /// Accepts the ringing call: applies the buffered offer, flushes the
  /// queued candidates, then answers and moves to `connected`.
  Future<void> acceptCall() async {
    if (_callState != CallState.incoming) return;
    if (_groupCallState != GroupCallState.idle) {
      _showError('End your current call first.');
      return;
    }
    final peer = _callPeer;
    if (peer == null) return;

    final offerSdp = _pendingOfferSdp;
    final transport = _callTransportFactory();
    _call = transport;
    _callRemoteDescriptionSet = false;
    // Item 13: every accepted call starts with a clean transcript, hand
    // pair and share state (redial history deliberately survives).
    _callChat.clear();
    _callHand = callHandDown;
    _callSharing = false;
    _callShareStream = null;
    _callPeerSharing = false;
    _localPreview = null;

    try {
      await transport.getUserMedia(
        audio: true,
        video: true,
        audioConstraints: await _prepareAudioCapture(),
        videoConstraints: videoConstraintsFor(_audioSettings),
      );
      unawaited(_refreshLocalPreview());
      await transport.createPeerConnection(
        onIceCandidate: (candidateJson) {
          if (!identical(_call, transport)) return;
          _socket.sendCallIce(
            CallIcePayload(to: peer, candidate: candidateJson),
          );
        },
        onTrack: _notify,
        onConnectionStateChange: (state) =>
            _handleCallConnectionState(transport, state),
        onShareState: (sharing) {
          if (!identical(_call, transport)) return;
          if (_callPeerSharing == sharing) return;
          _callPeerSharing = sharing;
          _notify();
        },
        shareState: () => _callSharing,
      );
      await transport.addTracks();
      await transport.applyBitrate(_audioSettings.bitrate);
      if (offerSdp != null && offerSdp.isNotEmpty) {
        await transport.setRemoteDescription('offer', offerSdp);
        _callRemoteDescriptionSet = true;
        await _flushPendingIce(transport);
      }
      final answer = await transport.createAnswer();
      await transport.setLocalDescription('answer', answer);
      if (!identical(_call, transport)) return;
      _pendingOfferSdp = null;
      _socket.sendCallAnswer(CallAnswerPayload(to: peer, sdp: answer));
      _callState = CallState.connected;
      // Item 13: a connected call feeds the redial list (RAM only).
      _pushRecentCall(peer);
      _notify();
    } catch (_) {
      if (!identical(_call, transport)) return;
      await _cleanupCall();
      _showError('Could not answer the call.');
    }
  }

  /// Declines the ringing call and tells the caller.
  void rejectCall() {
    final peer = _callPeer;
    if (peer != null) _socket.sendCallReject(CallEndPayload(to: peer));
    unawaited(_cleanupCall());
  }

  /// Hangs up the active call and tells the peer.
  void endCall() {
    final peer = _callPeer;
    if (peer != null) _socket.sendCallEnd(CallEndPayload(to: peer));
    unawaited(_cleanupCall());
  }

  void _handleCallOffer(CallOfferRelay relay) {
    // One call at a time: a second offer while busy is dropped rather than
    // tearing down the live call.
    if (_callState != CallState.idle) return;
    _pendingOfferSdp = relay.sdp;
    _pendingIce.clear();
    _callRemoteDescriptionSet = false;
    _callPeer = relay.fromUsername;
    _callState = CallState.incoming;
    _notify();
  }

  Future<void> _handleCallAnswer(CallAnswerRelay relay) async {
    final transport = _call;
    if (transport != null && relay.sdp.isNotEmpty) {
      try {
        await transport.setRemoteDescription('answer', relay.sdp);
        _callRemoteDescriptionSet = true;
        await _flushPendingIce(transport);
      } catch (_) {
        // A rejected answer leaves the caller in `calling`; the peer's
        // hang-up or the connection state will reset it.
      }
    }
    if (_callState == CallState.idle) return;
    _callState = CallState.connected;
    // Item 13: the caller's side of the redial push.
    final peer = _callPeer;
    if (peer != null) _pushRecentCall(peer);
    _notify();
  }

  Future<void> _handleCallIce(CallIceRelay relay) async {
    if (relay.candidate.isEmpty) return;
    final transport = _call;
    if (transport == null || !_callRemoteDescriptionSet) {
      // Candidates usually arrive before the callee accepts; hold them until
      // a remote description exists, exactly like the web client.
      _pendingIce.add(relay.candidate);
      return;
    }
    try {
      await transport.addIceCandidate(relay.candidate);
    } catch (_) {
      // A malformed or stale candidate must not break the call.
    }
  }

  void _handleCallHangup(CallEndRelay relay) {
    unawaited(_cleanupCall());
  }

  void _handleCallConnectionState(CallTransport transport, String state) {
    if (!identical(_call, transport)) return;
    if (state == 'disconnected' || state == 'failed' || state == 'closed') {
      unawaited(_cleanupCall());
    }
  }

  Future<void> _flushPendingIce(CallTransport transport) async {
    if (_pendingIce.isEmpty) return;
    final pending = List<String>.of(_pendingIce);
    _pendingIce.clear();
    for (final candidate in pending) {
      try {
        await transport.addIceCandidate(candidate);
      } catch (_) {
        // Skip candidates the platform rejects; the rest still apply.
      }
    }
  }

  /// Releases media, drops buffered signaling state and returns to idle.
  ///
  /// The state reset happens synchronously so callers (and the UI) observe
  /// `idle` immediately; closing the transport is awaited afterwards.
  Future<void> _cleanupCall() async {
    final transport = _call;
    final shareStream = _callShareStream;
    _call = null;
    _callState = CallState.idle;
    _callPeer = null;
    _callRemoteDescriptionSet = false;
    _pendingOfferSdp = null;
    _pendingIce.clear();
    _callMuted = false;
    _callVideoOff = false;
    _pttHeld = false;
    _speakerOn = false;
    // Item 13: the transcript, hands and share state die with the call;
    // the redial list deliberately survives (wiped on logout only).
    _callChat.clear();
    _callHand = callHandDown;
    _callSharing = false;
    _callShareStream = null;
    _callPeerSharing = false;
    _localPreview = null;
    _notify();
    if (shareStream != null) {
      try {
        for (final track in shareStream.getVideoTracks()) {
          track.stop();
        }
      } catch (_) {
        // The platform may already have released the projection.
      }
    }
    if (transport == null) return;
    try {
      await transport.close();
    } catch (_) {
      // Nothing left to release if the platform already closed it.
    }
  }

  // ── Group calls (mesh + SFU) ───────────────────────────────────────────
  //
  // Mesh signaling follows the frozen contract: existing participants always
  // offer to a joiner, the joiner always answers, and candidates queue per
  // peer until that peer's remote description exists. `sfu` rooms skip mesh
  // entirely — the client asks for LiveKit credentials and joins the room.

  GroupCallState get groupCallState => _groupCallState;

  /// Group the current call belongs to, or null while idle.
  String? get groupCallId => _groupCallId;

  /// `mesh` or `sfu` for the current call (or the last one while idle).
  String get groupCallTopology => _groupCallTopology;

  /// Live SFU room handle; null for mesh calls or while idle.
  SfuTransport? get groupCallSfu => _sfu;

  /// Mesh participants (SFU rooms report through [groupCallSfuParticipants]).
  List<GroupCallParticipant> get groupCallParticipants {
    if (_groupCallTopology == CallTopology.sfu) {
      final sfu = _sfu;
      if (sfu == null) return const <GroupCallParticipant>[];
      return <GroupCallParticipant>[
        for (final participant in sfu.participants)
          GroupCallParticipant(
            userId: participant.identity,
            username: participant.name,
          ),
      ];
    }
    return List<GroupCallParticipant>.unmodifiable(
      _groupCallParticipants.values,
    );
  }

  /// Shared capture stream for mesh peer connections; null until captured.
  webrtc.MediaStream? get groupCallLocalStream => _groupCallCapture?.localStream;

  /// Transport backing one mesh peer tile; null for SFU rooms.
  CallTransport? groupCallTransportFor(String userId) =>
      _groupCallTransports[userId];

  // ── Item 13 getters ─────────────────────────────────────────────────────

  /// 1:1 in-call transcript (oldest first), wiped when the call ends.
  List<CallChatMessage> get callChat => List<CallChatMessage>.unmodifiable(_callChat);

  /// 1:1 raised-hand pair.
  CallHandPair get callHand => _callHand;

  /// Redial list, most recent first (client RAM only, wiped on logout).
  List<RecentCall> get recentCalls => List<RecentCall>.unmodifiable(_recentCalls);

  /// True while the 1:1 screen share is live.
  bool get callSharing => _callSharing;

  /// Screen stream for the 1:1 local preview while sharing.
  webrtc.MediaStream? get callShareStream => _callShareStream;

  /// Remote peer's share badge (1:1).
  bool get callPeerSharing => _callPeerSharing;

  /// 1:1 local preview (camera or screen); null before capture.
  webrtc.MediaStream? get callLocalPreview => _localPreview;

  /// Group in-call transcript (oldest first), wiped when the call ends.
  List<CallChatMessage> get groupCallChat =>
      List<CallChatMessage>.unmodifiable(_groupCallChat);

  /// Raised hands keyed by wire userId.
  Map<String, bool> get groupCallHands => Map<String, bool>.unmodifiable(_groupCallHands);

  /// True while our mesh/SFU screen share is live.
  bool get groupCallSharing => _groupSharing;

  /// Screen stream for the group local preview while sharing (mesh).
  webrtc.MediaStream? get groupShareStream => _groupShareStream;

  /// Mesh peers currently sharing, keyed by wire userId.
  Map<String, bool> get groupCallPeerSharing =>
      Map<String, bool>.unmodifiable(_groupPeerSharing);

  /// Group local preview (mesh); null before capture.
  webrtc.MediaStream? get groupLocalPreview => _groupLocalPreview;

  /// Loudest mesh speaker above the threshold, or null (rings a tile).
  String? get groupSpeakingUserId => _groupSpeakingUserId;

  // ── Item 13 actions: in-call chat, hands, redial, share, speaker, key ──
  //
  // Every helper here mirrors the web client's ChatContext / group-calls
  // wiring; nothing call-scoped is ever persisted.

  /// 1:1 in-call chat: encrypts to the live peer, appends locally and
  /// relays. The server's echo back to us is skipped in the receive
  /// handler (the payload is encrypted to the peer, so we could not
  /// decrypt our own copy anyway).
  Future<bool> sendCallChat(String text) async {
    final peer = _callPeer;
    final me = _me;
    if (peer == null || me == null || _callState == CallState.idle) {
      return false;
    }
    final clipped = clipCallChatText(text.trim());
    if (clipped.isEmpty) return false;
    final payload = await encryptCallChatDm(_e2ee, peer, clipped);
    if (payload == null) {
      _showError('Secure session not ready. Please try again.');
      return false;
    }
    _socket.sendCallChat(
      CallChatPayload(to: peer, ciphertext: payload.ciphertext, iv: payload.iv),
    );
    final next = appendCallChat(
      _callChat,
      CallChatMessage(
        id: generateUuidV4(),
        fromUsername: me.username,
        text: clipped,
        at: DateTime.now().millisecondsSinceEpoch,
        self: true,
      ),
    );
    _callChat
      ..clear()
      ..addAll(next);
    _notify();
    return true;
  }

  /// Group in-call chat: one plaintext, one pairwise ciphertext per member
  /// (the `group:message:send` pattern), local append included.
  Future<bool> sendGroupCallChat(String text) async {
    final groupId = _groupCallId;
    final me = _me;
    if (groupId == null || me == null) return false;
    if (_groupCallState == GroupCallState.idle) return false;
    GroupInfo? group;
    for (final candidate in _groups) {
      if (candidate.groupId == groupId) {
        group = candidate;
        break;
      }
    }
    if (group == null) return false;
    final clipped = clipCallChatText(text.trim());
    if (clipped.isEmpty) return false;
    final members = <String>{
      for (final member in group.members) member.username,
      // The fan-out needs our own copy so the echo decrypts, even if the
      // roster ever omits the sender.
      me.username,
    };
    final entries = await encryptCallChatGroup(
      _e2ee,
      me.username,
      members.toList(),
      clipped,
    );
    if (entries == null) {
      _showError('Secure session not ready. Please try again.');
      return false;
    }
    _socket.sendGroupCallChat(
      GroupCallChatPayload(
        groupId: groupId,
        ciphertexts: <GroupCallCiphertextEntry>[
          for (final entry in entries)
            GroupCallCiphertextEntry(
              to: entry.to,
              ciphertext: entry.ciphertext,
              iv: entry.iv,
            ),
        ],
      ),
    );
    final next = appendCallChat(
      _groupCallChat,
      CallChatMessage(
        id: generateUuidV4(),
        fromUsername: me.username,
        text: clipped,
        at: DateTime.now().millisecondsSinceEpoch,
        self: true,
      ),
    );
    _groupCallChat
      ..clear()
      ..addAll(next);
    _notify();
    return true;
  }

  /// 1:1 raise-hand: pure relay, no server state. The server echoes back
  /// to us, so that echo is the single source of truth for both sides.
  void toggleCallHand() {
    final peer = _callPeer;
    if (peer == null || _callState != CallState.connected) return;
    _socket.sendCallHand(CallHandPayload(to: peer, raised: !_callHand.self));
  }

  /// Group raise-hand: the server fans our change out to every member
  /// (ourselves included); we apply ours from that relay.
  void toggleGroupHand() {
    final groupId = _groupCallId;
    final me = _me;
    if (groupId == null || me == null) return;
    if (_groupCallState == GroupCallState.idle) return;
    _socket.sendGroupCallHand(
      GroupCallHandPayload(
        groupId: groupId,
        raised: _groupCallHands[me.userId] != true,
      ),
    );
  }

  /// Pushes a connected 1:1 peer onto the RAM-only redial list (capped,
  /// wiped on logout, never persisted).
  void _pushRecentCall(String peer) {
    final next = pushRecentCall(
      _recentCalls,
      peer,
      DateTime.now().millisecondsSinceEpoch,
    );
    _recentCalls
      ..clear()
      ..addAll(next);
  }

  /// Rebuilds the 1:1 preview with a fresh stream identity so renderers
  /// re-bind to whichever track is live (camera ↔ screen).
  ///
  /// Fire-and-forget: callers must never `await` this. The stream channel
  /// is cosmetic and can stall (denied permission, headless platform), so
  /// it must not gate signaling — the state flip + `_notify()` happen on
  /// the caller's side, and this refresh re-notifies once it lands.
  Future<void> _refreshLocalPreview() async {
    final gen = ++_localPreviewGen;
    try {
      final video = _callSharing
          ? _callShareStream?.getVideoTracks().firstOrNull
          : _call?.localStream?.getVideoTracks().firstOrNull;
      if (video == null) {
        _localPreview = null;
        _notify();
        return;
      }
      final preview = await webrtc.createLocalMediaStream(
        'local-preview-${++_previewSeq}',
      );
      await preview.addTrack(video);
      if (gen != _localPreviewGen) return; // a newer refresh won
      _localPreview = preview;
      _notify();
    } catch (_) {
      // The preview is cosmetic; a platform without the stream channel
      // falls back to the placeholder instead of breaking the share.
      if (gen != _localPreviewGen) return;
      _localPreview = null;
      _notify();
    }
  }

  /// Same re-bind contract as [_refreshLocalPreview], for the group call.
  Future<void> _refreshGroupPreview() async {
    final gen = ++_groupPreviewGen;
    try {
      final video = _groupSharing
          ? _groupShareStream?.getVideoTracks().firstOrNull
          : _groupCallCapture?.localStream?.getVideoTracks().firstOrNull;
      if (video == null) {
        _groupLocalPreview = null;
        _notify();
        return;
      }
      final preview = await webrtc.createLocalMediaStream(
        'group-preview-${++_previewSeq}',
      );
      await preview.addTrack(video);
      if (gen != _groupPreviewGen) return; // a newer refresh won
      _groupLocalPreview = preview;
      _notify();
    } catch (_) {
      // Cosmetic surface only — see [_refreshLocalPreview].
      if (gen != _groupPreviewGen) return;
      _groupLocalPreview = null;
      _notify();
    }
  }

  /// Starts the 1:1 screen share: camera replacement on the frozen wire —
  /// `replaceTrack` keeps the same sender/m-line, so zero renegotiation.
  /// Returns false when the picker is cancelled (not an error path) or
  /// the call is not connected.
  Future<bool> startCallShare() async {
    if (_callState != CallState.connected) return false;
    final transport = _call;
    if (transport == null) return false;
    if (_callSharing) return true;
    final webrtc.MediaStream screen;
    try {
      screen = await transport.getDisplayMedia();
    } catch (_) {
      return false; // user cancelled the picker
    }
    final screenTrack = screen.getVideoTracks().firstOrNull;
    if (screenTrack == null) {
      await _stopStreamTracks(screen);
      return false;
    }
    final capture = transport.localStream;
    final cameraTrack = capture?.getVideoTracks().firstOrNull;
    try {
      await transport.replaceVideoTrack(screenTrack);
    } catch (_) {
      await _stopStreamTracks(screen);
      return false;
    }
    // The camera is released while its frames are not being sent.
    if (cameraTrack != null) {
      try {
        await cameraTrack.stop();
      } catch (_) {
        // Already ended.
      }
      await capture?.removeTrack(cameraTrack);
    }
    // The OS share bar can stop the share without going through us.
    screenTrack.onEnded = () => unawaited(stopCallShare());
    _callShareStream = screen;
    _callSharing = true;
    unawaited(_refreshLocalPreview());
    transport.sendShareState(true);
    _notify();
    return true;
  }

  /// Stops the 1:1 share: the camera is re-acquired first so the swap
  /// never shows a dead track, then the peer is re-told.
  Future<void> stopCallShare() async {
    if (!_callSharing && _callShareStream == null) return;
    final transport = _call;
    final screen = _callShareStream;
    _callSharing = false;
    _callShareStream = null;
    if (transport != null) {
      webrtc.MediaStreamTrack? cameraTrack;
      try {
        cameraTrack = await transport.acquireCamera(
          deviceId: _audioSettings.cameraDeviceId,
        );
        cameraTrack.enabled = !_callVideoOff;
      } catch (_) {
        _showError('Could not access camera or microphone.');
      }
      try {
        // Null clears the sender when the camera could not come back.
        await transport.replaceVideoTrack(cameraTrack);
      } catch (_) {
        // The connection may already be closing.
      }
      transport.sendShareState(false);
    }
    if (screen != null) await _stopStreamTracks(screen);
    unawaited(_refreshLocalPreview());
    _notify();
  }

  /// Starts the group screen share. Mesh replaces the camera track on
  /// every peer connection; SFU publishes a native LiveKit ScreenShare
  /// track (decision 2).
  Future<bool> startGroupShare() async {
    if (_groupCallState != GroupCallState.active) return false;
    if (_groupSharing) return true;
    if (_groupCallTopology == CallTopology.sfu) {
      final sfu = _sfu;
      if (sfu == null) return false;
      try {
        await sfu.setScreenShareEnabled(true);
      } catch (_) {
        return false; // user cancelled the OS picker
      }
      final stream = sfu.localScreenStream;
      if (stream == null) {
        try {
          await sfu.setScreenShareEnabled(false);
        } catch (_) {
          // Nothing to roll back.
        }
        return false;
      }
      _groupShareStream = stream;
      _groupSharing = true;
      _notify();
      return true;
    }
    final capture = _groupCallCapture;
    final captureStream = capture?.localStream;
    if (capture == null || captureStream == null) return false;
    final webrtc.MediaStream screen;
    try {
      screen = await capture.getDisplayMedia();
    } catch (_) {
      return false; // user cancelled the picker
    }
    final screenTrack = screen.getVideoTracks().firstOrNull;
    if (screenTrack == null) {
      await _stopStreamTracks(screen);
      return false;
    }
    final cameraTrack = captureStream.getVideoTracks().firstOrNull;
    for (final transport in List<CallTransport>.of(_groupCallTransports.values)) {
      try {
        await transport.replaceVideoTrack(screenTrack);
      } catch (_) {
        // A peer whose connection just closed fails here; the rest swap.
      }
    }
    if (cameraTrack != null) {
      try {
        await cameraTrack.stop();
      } catch (_) {
        // Already ended.
      }
      await captureStream.removeTrack(cameraTrack);
    }
    screenTrack.onEnded = () => unawaited(stopGroupShare());
    _groupShareStream = screen;
    _groupSharing = true;
    unawaited(_refreshGroupPreview());
    _broadcastGroupShareState(true);
    _notify();
    return true;
  }

  /// Stops the group share (mesh swap-back or SFU unpublish) and re-tells
  /// every mesh peer.
  Future<void> stopGroupShare() async {
    if (!_groupSharing && _groupShareStream == null) return;
    final screen = _groupShareStream;
    _groupSharing = false;
    _groupShareStream = null;
    if (_groupCallTopology == CallTopology.sfu) {
      final sfu = _sfu;
      if (sfu != null) {
        try {
          await sfu.setScreenShareEnabled(false);
        } catch (_) {
          // Best-effort; the publication dies with the room anyway.
        }
      }
      _notify();
      return;
    }
    final capture = _groupCallCapture;
    webrtc.MediaStreamTrack? cameraTrack;
    if (capture != null) {
      try {
        cameraTrack = await capture.acquireCamera(
          deviceId: _audioSettings.cameraDeviceId,
        );
        cameraTrack.enabled = !_callVideoOff;
      } catch (_) {
        _showError('Could not access camera or microphone.');
      }
    }
    for (final transport in List<CallTransport>.of(_groupCallTransports.values)) {
      try {
        await transport.replaceVideoTrack(cameraTrack);
      } catch (_) {
        // A peer whose connection just closed fails here.
      }
    }
    if (screen != null) await _stopStreamTracks(screen);
    _broadcastGroupShareState(false);
    unawaited(_refreshGroupPreview());
    _notify();
  }

  /// Pushes our share flag to every mesh peer over the P2P `sk-share`
  /// channels (each channel also re-sends its snapshot on open).
  void _broadcastGroupShareState(bool sharing) {
    if (_groupCallTopology != CallTopology.mesh) return;
    for (final transport
        in List<CallTransport>.of(_groupCallTransports.values)) {
      transport.sendShareState(sharing);
    }
  }

  /// Remote peer's mesh share badge from the `sk-share` channel.
  void _handlePeerShareState(String userId, bool sharing) {
    if (_groupCallState == GroupCallState.idle) return;
    if (_groupPeerSharing[userId] == sharing) return;
    if (sharing) {
      _groupPeerSharing[userId] = true;
    } else {
      _groupPeerSharing.remove(userId);
    }
    _notify();
  }

  /// Stops every track of a stream (screen teardown / cancelled picker).
  Future<void> _stopStreamTracks(webrtc.MediaStream stream) async {
    for (final track in stream.getTracks()) {
      try {
        await track.stop();
      } catch (_) {
        // A track that already ended needs no further cleanup.
      }
    }
  }

  // ── Item 13: mesh speaker sampling (decision 5, no wire) ───────────────

  void _startSpeakerPolling() {
    if (_speakerTimer != null) return;
    _speakerTimer = Timer.periodic(const Duration(milliseconds: 500), (_) {
      unawaited(_sampleSpeakerLevels());
    });
  }

  void _stopSpeakerPolling() {
    _speakerTimer?.cancel();
    _speakerTimer = null;
  }

  Future<void> _sampleSpeakerLevels() async {
    if (_speakerSampling) return;
    if (_groupCallState != GroupCallState.active ||
        _groupCallTopology != CallTopology.mesh) {
      _stopSpeakerPolling();
      return;
    }
    _speakerSampling = true;
    try {
      final levels = <String, double>{};
      for (final entry in _groupCallTransports.entries) {
        levels[entry.key] = await entry.value.audioLevel();
      }
      if (_groupCallState != GroupCallState.active ||
          _groupCallTopology != CallTopology.mesh) {
        return; // the call ended while stats were in flight
      }
      _meshLevels
        ..clear()
        ..addAll(levels);
      final next = pickActiveSpeaker(_meshLevels);
      if (next == _groupSpeakingUserId) return;
      _groupSpeakingUserId = next;
      _notify();
    } finally {
      _speakerSampling = false;
    }
  }

  // ── Item 13: SFU SFrame key coordination (decision 4) ──────────────────

  /// Debounced key fan-out — same 400 ms cadence as the web client.
  void _scheduleSfuKeySync() {
    if (_groupCallTopology != CallTopology.sfu || _sfu == null) return;
    _sfuKeyTimer?.cancel();
    _sfuKeyTimer = Timer(const Duration(milliseconds: 400), () {
      _sfuKeyTimer = null;
      unawaited(_sfuKeySync());
    });
  }

  /// Runs the pure convergence rule: the min-userId participant generates
  /// once, every key holder re-fans to sync late joiners, everyone else
  /// waits. The envelope rides pairwise-encrypted `group_call:key` frames;
  /// the server only relays them.
  Future<void> _sfuKeySync() async {
    final sfu = _sfu;
    final groupId = _groupCallId;
    final me = _me;
    if (sfu == null || groupId == null || me == null) return;
    if (_groupCallTopology != CallTopology.sfu) return;
    if (_groupCallState == GroupCallState.idle) return;
    final identities = <String>[
      me.userId,
      for (final participant in sfu.participants) participant.identity,
    ];
    final action = decideSfuKeyAction(me.userId, identities, _sfuKeyState);
    if (action is SfuKeyWait) return;
    if (action is SfuKeyGenerate) {
      _sfuKeyState = SfuKeyState(key: action.key, generator: me.userId);
      try {
        await sfu.setKey(action.key);
      } catch (_) {
        _sfuKeyState = null;
        return;
      }
    }
    final state = _sfuKeyState;
    if (state == null) return;
    final envelope = encodeSfuKeyEnvelope(state.key, state.generator);
    final ciphertexts = <GroupCallCiphertextEntry>[];
    for (final participant in sfu.participants) {
      // The LiveKit display name carries the pairwise-key username.
      final username = participant.name;
      if (!_e2ee.hasSharedKey(username)) continue;
      try {
        final payload = await _e2ee.encrypt(username, envelope);
        ciphertexts.add(
          GroupCallCiphertextEntry(
            to: username,
            ciphertext: payload.ciphertext,
            iv: payload.iv,
          ),
        );
      } catch (_) {
        // No session with this peer yet — the next membership change retries.
      }
    }
    if (ciphertexts.isEmpty) return;
    _socket.sendGroupCallKey(
      GroupCallKeyPayload(groupId: groupId, ciphertexts: ciphertexts),
    );
  }

  /// Incoming key envelope: decrypt our entry, adopt only a strictly
  /// smaller generator (the rule that prevents split-brain), register it
  /// with the provider. No echo — the sender keeps its own copy.
  Future<void> _handleGroupCallKey(GroupCallKeyRelay relay) async {
    if (relay.groupId != _groupCallId) return;
    if (_groupCallTopology != CallTopology.sfu) return;
    if (_groupCallState == GroupCallState.idle) return;
    final sfu = _sfu;
    final me = _me;
    if (sfu == null || me == null) return;
    GroupCallCiphertextEntry? entry;
    for (final candidate in relay.ciphertexts) {
      if (candidate.to == me.username) {
        entry = candidate;
        break;
      }
    }
    if (entry == null) return;
    final String plaintext;
    try {
      plaintext = await _e2ee.decrypt(
        relay.fromUsername,
        entry.ciphertext,
        entry.iv,
      );
    } catch (_) {
      return;
    }
    final envelope = decodeSfuKeyEnvelope(plaintext);
    if (envelope == null) return;
    if (!shouldAdoptSfuKey(_sfuKeyState, envelope.generator)) return;
    _sfuKeyState = envelope;
    try {
      await sfu.setKey(envelope.key);
    } catch (_) {
      _sfuKeyState = null;
    }
  }

  // ── Item 13: socket receive handlers ───────────────────────────────────

  Future<void> _handleCallChat(CallChatRelay relay) async {
    final me = _me?.username;
    if (me == null || _callState == CallState.idle) return;
    if (relay.fromUsername == me) return; // own echo, appended at send
    if (relay.fromUsername != _callPeer) return;
    final text = await decryptCallChatEntry(
      _e2ee,
      relay.fromUsername,
      <CallChatCipherEntry>[
        CallChatCipherEntry(
          to: me,
          ciphertext: relay.ciphertext,
          iv: relay.iv,
        ),
      ],
      me,
    );
    if (text == null) return;
    // The call may have ended (or moved on) while decrypting.
    if (_callState == CallState.idle || _callPeer != relay.fromUsername) {
      return;
    }
    final next = appendCallChat(
      _callChat,
      CallChatMessage(
        id: generateUuidV4(),
        fromUsername: relay.fromUsername,
        text: text,
        at: relay.at,
        self: false,
      ),
    );
    _callChat
      ..clear()
      ..addAll(next);
    _notify();
  }

  void _handleCallHand(CallHandRelay relay) {
    if (_callState == CallState.idle) return;
    final me = _me?.username;
    if (me == null) return;
    if (relay.fromUsername == me) {
      _callHand = applyCallHandPair(_callHand, CallHandWho.self, relay.raised);
    } else if (relay.fromUsername == _callPeer) {
      _callHand = applyCallHandPair(_callHand, CallHandWho.peer, relay.raised);
    } else {
      return;
    }
    _notify();
  }

  Future<void> _handleGroupCallChat(GroupCallChatRelay relay) async {
    final me = _me?.username;
    if (me == null) return;
    if (_groupCallState == GroupCallState.idle) return;
    if (relay.groupId != _groupCallId) return;
    if (relay.fromUsername == me) return; // own echo, appended at send
    final text = await decryptCallChatEntry(
      _e2ee,
      relay.fromUsername,
      <CallChatCipherEntry>[
        for (final entry in relay.ciphertexts)
          CallChatCipherEntry(
            to: entry.to,
            ciphertext: entry.ciphertext,
            iv: entry.iv,
          ),
      ],
      me,
    );
    if (text == null) return;
    // Rendered only while this call is live (spec 13.1).
    if (_groupCallState == GroupCallState.idle) return;
    if (relay.groupId != _groupCallId) return;
    final next = appendCallChat(
      _groupCallChat,
      CallChatMessage(
        id: generateUuidV4(),
        fromUsername: relay.fromUsername,
        text: text,
        at: relay.at,
        self: false,
      ),
    );
    _groupCallChat
      ..clear()
      ..addAll(next);
    _notify();
  }

  void _handleGroupCallHand(GroupCallHandRelay relay) {
    if (_groupCallState == GroupCallState.idle) return;
    if (relay.groupId != _groupCallId) return;
    // Own relays included: the server fans the change out to every member,
    // so the relay is the single source of truth for both sides.
    final current = _groupCallHands;
    final next = applyHandRelay(current, relay.from, relay.raised);
    if (identical(next, current)) return;
    current
      ..clear()
      ..addAll(next);
    _notify();
  }

  void _handleGroupCallHandState(GroupCallHandStatePayload payload) {
    if (_groupCallState == GroupCallState.idle) return;
    if (payload.groupId != _groupCallId) return;
    _groupCallHands
      ..clear()
      ..addAll(handsFromSnapshot(payload.hands));
    _notify();
  }

  /// Starts a group call in [groupId], or surfaces the 1:1 conflict guard.
  Future<void> joinGroupCall(String groupId) async {
    if (_groupCallState != GroupCallState.idle || groupId.isEmpty) return;
    if (_callState != CallState.idle) {
      _showError('End your current call first.');
      return;
    }

    GroupInfo? group;
    for (final candidate in _groups) {
      if (candidate.groupId == groupId) {
        group = candidate;
        break;
      }
    }
    final topology = group?.topology ?? CallTopology.mesh;

    _groupCallState = GroupCallState.joining;
    _groupCallId = groupId;
    _groupCallTopology = topology;
    _callVideoOff = false;
    _groupCallParticipants.clear();
    _groupCallUsernames.clear();
    _groupCallTransports.clear();
    _groupCallRemoteReady.clear();
    _groupCallPendingIce.clear();
    _groupCallLateJoiners.clear();
    // Item 13: every join starts with a clean transcript, hands, share
    // state and SFU key (the roster / hand_state snapshots refill hands).
    _groupCallChat.clear();
    _groupCallHands.clear();
    _groupSharing = false;
    _groupShareStream = null;
    _groupPeerSharing.clear();
    _groupLocalPreview = null;
    _groupSpeakingUserId = null;
    _meshLevels.clear();
    _stopSpeakerPolling();
    _sfuKeyState = null;
    _sfuKeyTimer?.cancel();
    _sfuKeyTimer = null;
    _notify();

    if (topology == CallTopology.sfu) {
      _socket.sendGroupCallSfuToken(GroupCallSfuTokenPayload(groupId: groupId));
    } else {
      _socket.sendGroupCallJoin(GroupCallJoinPayload(groupId: groupId));
    }
  }

  /// Leaves the current group call (mesh) or disposes the SFU room.
  void leaveGroupCall() {
    if (_groupCallState == GroupCallState.idle) return;
    final groupId = _groupCallId;
    if (groupId != null && _groupCallTopology == CallTopology.mesh) {
      _socket.sendGroupCallLeave(GroupCallLeavePayload(groupId: groupId));
    }
    unawaited(_cleanupGroupCall());
  }

  /// Asks the server to switch the room's topology (admin only server-side).
  void setGroupTopology(String groupId, String topology) {
    _socket.sendGroupTopology(
      GroupTopologyPayload(
        groupId: groupId,
        topology: CallTopology.normalize(topology),
      ),
    );
  }

  void setGroupPersistent(String groupId, bool persistent) {
    _socket.sendGroupPersistentSet(
      GroupPersistentPayload(groupId: groupId, persistent: persistent),
    );
  }

  void loadGroupHistory(String groupId) {
    if (groupId.isEmpty) return;
    _socket.sendGroupHistory(GroupHistoryPayload(groupId: groupId));
  }

  Future<void> _handleGroupCallRoster(GroupCallRosterPayload payload) async {
    if (payload.groupId != _groupCallId) return;
    if (_groupCallTopology != CallTopology.mesh) return;

    final me = _me?.userId;
    final next = <String, GroupCallParticipant>{};
    for (final peer in payload.peers) {
      if (peer.userId == me) continue;
      next[peer.userId] = GroupCallParticipant(
        userId: peer.userId,
        username: peer.username,
      );
      _groupCallUsernames[peer.userId] = peer.username;
    }

    // Peers that announced themselves while this roster was in flight are not
    // part of the snapshot; keep them so the offer pass below reaches them.
    final lateJoiners = List<String>.of(_groupCallLateJoiners);
    _groupCallLateJoiners.clear();
    for (final userId in lateJoiners) {
      final existing = _groupCallParticipants[userId];
      if (existing != null) next[userId] = existing;
    }

    for (final userId in _groupCallTransports.keys.toList()) {
      if (next.containsKey(userId)) continue;
      final transport = _groupCallTransports.remove(userId);
      _groupCallRemoteReady.remove(userId);
      _groupCallPendingIce.remove(userId);
      if (transport != null) unawaited(transport.close());
    }

    _groupCallParticipants
      ..clear()
      ..addAll(next);
    _groupCallState = GroupCallState.active;
    // Item 13: the roster carries the ephemeral hand snapshot.
    _groupCallHands
      ..clear()
      ..addAll(handsFromSnapshot(payload.hands));
    // Mesh speaker ring: samples inbound audio stats locally (SFU rooms use
    // LiveKit's own levels instead).
    if (_groupCallTopology == CallTopology.mesh) _startSpeakerPolling();
    _notify();

    // The joiner answers incoming offers; capture once up front so the first
    // answer can publish media without a second signaling round-trip.
    await _ensureGroupCapture();

    // Two clients can join inside one round trip: the later joiner is absent
    // from this snapshot, so offer to them now that we are active.
    for (final userId in lateJoiners) {
      if (!_groupCallParticipants.containsKey(userId)) continue;
      if (_groupCallState != GroupCallState.active) return;
      await _offerToGroupPeer(userId);
    }
  }

  Future<void> _handleGroupCallJoined(GroupCallJoinedPayload payload) async {
    if (payload.groupId != _groupCallId) return;
    if (payload.from == _me?.userId) return;
    if (_groupCallState == GroupCallState.idle) return;
    if (_groupCallTopology != CallTopology.mesh) return;

    _groupCallParticipants[payload.from] = GroupCallParticipant(
      userId: payload.from,
      username: payload.fromUsername,
    );
    _groupCallUsernames[payload.from] = payload.fromUsername;
    _notify();

    if (_groupCallState != GroupCallState.active) {
      // Our roster has not landed yet, so it cannot list this peer. Remember
      // them and offer as soon as the server activates the call.
      _groupCallLateJoiners.add(payload.from);
      return;
    }

    // Frozen glare rule: existing participants always offer to the newcomer.
    await _offerToGroupPeer(payload.from);
  }

  Future<void> _handleGroupCallOffer(GroupCallOfferRelay relay) async {
    if (relay.groupId != _groupCallId) return;
    if (_groupCallState != GroupCallState.active) return;
    if (_groupCallTopology != CallTopology.mesh) return;

    _groupCallParticipants[relay.from] = GroupCallParticipant(
      userId: relay.from,
      username: relay.fromUsername,
    );
    _groupCallUsernames[relay.from] = relay.fromUsername;
    _notify();

    var transport = _groupCallTransports[relay.from];
    if (transport == null) {
      final created = _callTransportFactory();
      _groupCallTransports[relay.from] = created;
      final peerUserId = relay.from;
      final peerUsername = relay.fromUsername;
      try {
        await created.createPeerConnection(
          onIceCandidate: (candidateJson) {
            if (!identical(_groupCallTransports[peerUserId], created)) return;
            _socket.sendGroupCallIce(
              GroupCallIcePayload(
                groupId: _groupCallId!,
                to: peerUsername,
                candidate: candidateJson,
              ),
            );
          },
          onTrack: _notify,
          onConnectionStateChange: (_) {},
          onShareState: (sharing) => _handlePeerShareState(peerUserId, sharing),
          shareState: () => _groupSharing,
        );
        final stream = await _ensureGroupCapture();
        await created.addTracks(stream: stream);
      } catch (_) {
        _groupCallTransports.remove(peerUserId);
        unawaited(created.close());
        return;
      }
      transport = created;
    }

    try {
      await transport.setRemoteDescription('offer', relay.sdp);
      _groupCallRemoteReady.add(relay.from);
      await _flushGroupIce(relay.from);
      final answer = await transport.createAnswer();
      await transport.setLocalDescription('answer', answer);
      if (!identical(_groupCallTransports[relay.from], transport)) return;
      _socket.sendGroupCallAnswer(
        GroupCallAnswerPayload(
          groupId: _groupCallId!,
          to: relay.fromUsername,
          sdp: answer,
        ),
      );
    } catch (_) {
      // A malformed offer is dropped; the peer retries or leaves.
    }
  }

  Future<void> _handleGroupCallAnswer(GroupCallAnswerRelay relay) async {
    if (relay.groupId != _groupCallId || relay.sdp.isEmpty) return;
    final transport = _groupCallTransports[relay.from];
    if (transport == null) return;
    try {
      await transport.setRemoteDescription('answer', relay.sdp);
      _groupCallRemoteReady.add(relay.from);
      await _flushGroupIce(relay.from);
    } catch (_) {
      // A rejected answer leaves the offer outstanding; `left` cleans up.
    }
  }

  Future<void> _handleGroupCallIce(GroupCallIceRelay relay) async {
    if (relay.groupId != _groupCallId || relay.candidate.isEmpty) return;
    final transport = _groupCallTransports[relay.from];
    if (transport == null || !_groupCallRemoteReady.contains(relay.from)) {
      (_groupCallPendingIce[relay.from] ??= <String>[]).add(relay.candidate);
      return;
    }
    try {
      await transport.addIceCandidate(relay.candidate);
    } catch (_) {
      // Stale candidates must not break the call.
    }
  }

  void _handleGroupCallLeft(GroupCallLeftPayload payload) {
    if (payload.groupId != _groupCallId) return;
    if (payload.from == _me?.userId) {
      unawaited(_cleanupGroupCall());
      return;
    }
    final transport = _groupCallTransports.remove(payload.from);
    _groupCallParticipants.remove(payload.from);
    _groupCallUsernames.remove(payload.from);
    _groupCallRemoteReady.remove(payload.from);
    _groupCallPendingIce.remove(payload.from);
    _groupCallLateJoiners.remove(payload.from);
    // Item 13: a leaver's hand and share badge die with their tile.
    if (_groupCallHands.remove(payload.from) != null) _notify();
    final wasSharing = _groupPeerSharing.remove(payload.from);
    if (wasSharing != null) _notify();
    _meshLevels.remove(payload.from);
    if (transport != null) unawaited(transport.close());
    _notify();
  }

  Future<void> _handleGroupCallSfuCredentials(
    SfuCredentialsPayload payload,
  ) async {
    if (payload.groupId != _groupCallId) return;
    if (_groupCallState == GroupCallState.idle) return;
    if (_groupCallTopology != CallTopology.sfu || _sfu != null) return;

    final sfu = _sfuTransportFactory();
    _sfu = sfu;
    sfu.onChanged = () {
      if (!identical(_sfu, sfu)) return;
      _notify();
      // Membership changed inside the room: re-run the SFU key rule.
      _scheduleSfuKeySync();
    };
    // Item 13: LiveKit's own levels drive the speaker ring.
    sfu.onSpeaking = (userId) {
      if (!identical(_sfu, sfu)) return;
      if (_groupSpeakingUserId == userId) return;
      _groupSpeakingUserId = userId;
      _notify();
    };
    try {
      await sfu.connect(payload.url, payload.token);
      if (!identical(_sfu, sfu)) {
        await sfu.dispose();
        return;
      }
      _groupCallState = GroupCallState.active;
      _notify();
      _scheduleSfuKeySync();
    } catch (_) {
      if (identical(_sfu, sfu)) {
        _sfu = null;
        await sfu.dispose();
        await _cleanupGroupCall();
        _showError('Could not join the group call.');
      }
    }
  }

  /// Creates one mesh peer connection and sends it an offer.
  Future<void> _offerToGroupPeer(String userId) async {
    final username = _groupCallUsernames[userId];
    if (username == null) return;
    if (_groupCallTransports.containsKey(userId)) return;

    final transport = _callTransportFactory();
    _groupCallTransports[userId] = transport;
    try {
      await transport.createPeerConnection(
        onIceCandidate: (candidateJson) {
          if (!identical(_groupCallTransports[userId], transport)) return;
          _socket.sendGroupCallIce(
            GroupCallIcePayload(
              groupId: _groupCallId!,
              to: username,
              candidate: candidateJson,
            ),
          );
        },
        onTrack: _notify,
        onConnectionStateChange: (_) {},
        onShareState: (sharing) => _handlePeerShareState(userId, sharing),
        shareState: () => _groupSharing,
      );
      final stream = await _ensureGroupCapture();
      await transport.addTracks(stream: stream);
      final offer = await transport.createOffer();
      await transport.setLocalDescription('offer', offer);
      if (!identical(_groupCallTransports[userId], transport)) return;
      _socket.sendGroupCallOffer(
        GroupCallOfferPayload(
          groupId: _groupCallId!,
          to: username,
          sdp: offer,
        ),
      );
    } catch (_) {
      final stale = _groupCallTransports.remove(userId);
      if (stale != null) unawaited(stale.close());
      _showError('Could not start the group call.');
    }
  }

  /// Captures mic and camera once per group call and shares the stream across
  /// every peer connection. Returns null when capture failed (and the call was
  /// torn down).
  Future<webrtc.MediaStream?> _ensureGroupCapture() async {
    final existing = _groupCallCapture;
    // The transport only exists after a successful getUserMedia, so its
    // presence is the capture flag even when the platform reports no stream.
    if (existing != null) return existing.localStream;

    final capture = _callTransportFactory();
    _groupCallCapture = capture;
    try {
      await capture.getUserMedia(
        audio: true,
        video: true,
        audioConstraints: await _prepareAudioCapture(),
        videoConstraints: videoConstraintsFor(_audioSettings),
      );
    } catch (_) {
      if (identical(_groupCallCapture, capture)) _groupCallCapture = null;
      try {
        await capture.close();
      } catch (_) {
        // Nothing left to release.
      }
      _showError('Could not start the group call.');
      unawaited(_cleanupGroupCall());
      return null;
    }
    unawaited(_refreshGroupPreview());
    return capture.localStream;
  }

  Future<void> _flushGroupIce(String userId) async {
    final pending = _groupCallPendingIce.remove(userId);
    if (pending == null || pending.isEmpty) return;
    final transport = _groupCallTransports[userId];
    if (transport == null) return;
    for (final candidate in pending) {
      try {
        await transport.addIceCandidate(candidate);
      } catch (_) {
        // Skip candidates the platform rejects; the rest still apply.
      }
    }
  }

  /// Releases every group-call resource and returns to idle synchronously
  /// before awaiting the teardown.
  Future<void> _cleanupGroupCall() async {
    final transports = List<CallTransport>.of(_groupCallTransports.values);
    final capture = _groupCallCapture;
    final sfu = _sfu;
    final shareStream = _groupShareStream;

    _groupCallTransports.clear();
    _groupCallCapture = null;
    _sfu = null;
    _groupCallParticipants.clear();
    _groupCallUsernames.clear();
    _groupCallRemoteReady.clear();
    _groupCallPendingIce.clear();
    _groupCallLateJoiners.clear();
    _groupCallState = GroupCallState.idle;
    _groupCallId = null;
    _groupCallTopology = CallTopology.mesh;
    _callVideoOff = false;
    // Item 13: transcript, hands, share, speaker and SFU key all die with
    // the call — nothing call-scoped outlives it.
    _groupCallChat.clear();
    _groupCallHands.clear();
    _groupSharing = false;
    _groupShareStream = null;
    _groupPeerSharing.clear();
    _groupLocalPreview = null;
    _groupSpeakingUserId = null;
    _meshLevels.clear();
    _stopSpeakerPolling();
    _sfuKeyState = null;
    _sfuKeyTimer?.cancel();
    _sfuKeyTimer = null;
    _notify();

    if (shareStream != null) {
      try {
        for (final track in shareStream.getVideoTracks()) {
          track.stop();
        }
      } catch (_) {
        // The platform may already have released the projection.
      }
    }
    for (final transport in transports) {
      try {
        await transport.close();
      } catch (_) {
        // Already closed.
      }
    }
    if (capture != null) {
      try {
        await capture.close();
      } catch (_) {
        // Already closed.
      }
    }
    if (sfu != null) {
      try {
        await sfu.dispose();
      } catch (_) {
        // Best-effort teardown.
      }
    }
  }

  // ── Typing (C1) ────────────────────────────────────────────────────────

  /// Starts (or keeps alive) the outgoing typing burst for [target]. While
  /// the burst is live the timer re-emits every [typingRepeatDelay]; a
  /// repeat call for the same conversation is throttled to that cadence.
  void sendTyping(ConversationTarget target) {
    if (_typingBurstActive && _typingTarget == target) return;
    if (_typingBurstActive) {
      // Conversation switched mid-burst: clear the previous indicator first.
      _stopTypingBurst();
    }
    _typingTarget = target;
    _typingBurstActive = true;
    _emitTyping(target, active: true);
    _typingRepeatTimer = Timer.periodic(typingRepeatDelay, (_) {
      final live = _typingTarget;
      if (!_typingBurstActive || live == null) return;
      _emitTyping(live, active: true);
    });
  }

  /// Ends the outgoing burst with an `active:false` (C1).
  void stopTyping() => _stopTypingBurst();

  void _stopTypingBurst() {
    _typingRepeatTimer?.cancel();
    _typingRepeatTimer = null;
    final target = _typingTarget;
    if (_typingBurstActive && target != null) _emitTyping(target, active: false);
    _typingBurstActive = false;
    _typingTarget = null;
  }

  void _emitTyping(ConversationTarget target, {required bool active}) {
    if (!_socket.isConnected) return;
    _enqueueOp(_noopOp);
    _socket.sendTypingSend(
      TypingSendPayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        active: active,
      ),
    );
  }

  void _handleTypingChanged(TypingChangedPayload payload) {
    final key = payload.groupId != null
        ? 'group:${payload.groupId}:${payload.fromUsername}'
        : 'dm:${payload.fromUsername}';

    _typingHideTimers[key]?.cancel();
    _typingHideTimers.remove(key);

    if (!payload.active) {
      if (_typing.remove(key) != null) _notify();
      return;
    }
    _typing[key] = DateTime.now().millisecondsSinceEpoch + typingHideMs;
    // Auto-hide even when `active:false` is lost (spec C1: 6 s).
    _typingHideTimers[key] = Timer(typingHideDelay, () {
      _typingHideTimers.remove(key);
      if (_typing.remove(key) != null) _notify();
    });
    _notify();
  }

  /// Drops every incoming indicator and its timer (disconnect/logout).
  void _clearTypingIndicators() {
    for (final timer in _typingHideTimers.values) {
      timer.cancel();
    }
    _typingHideTimers.clear();
    _typing.clear();
  }

  // ── Read receipts (C2) ────────────────────────────────────────────────

  /// Emits `receipt:read` for [peer] when [upTo] advances past the last
  /// receipt we sent (repeats are dropped to spare the rate-limit bucket).
  void sendReadReceipt(String peer, int upTo) {
    if (!_socket.isConnected) return;
    final last = _lastSentReceipt[peer];
    if (last != null && upTo <= last) return;
    _lastSentReceipt[peer] = upTo;
    _enqueueOp(_noopOp);
    _socket.sendReceiptRead(ReceiptReadPayload(to: peer, upTo: upTo));
  }

  /// Highest timestamp among the DM messages [peer] sent us — the `upTo`
  /// bound for our outgoing receipt.
  int? _computeUpTo(String peer) {
    final entries = _privateByPeer[peer];
    if (entries == null) return null;
    int? max;
    for (final entry in entries) {
      final message = entry.value;
      if (message.isOwn || message.fromUsername != peer) continue;
      if (max == null || message.timestamp > max) max = message.timestamp;
    }
    return max;
  }

  void _handleReceiptRead(ReceiptReadRelay payload) {
    final previous = _readUpTo[payload.fromUsername] ?? 0;
    if (payload.upTo <= previous) return;
    _readUpTo[payload.fromUsername] = payload.upTo;
    _notify();
  }

  // ── App focus (C7) ────────────────────────────────────────────────────

  /// Reports the app's focus state. Gaining focus clears the open
  /// conversation's unread counter and re-sends its DM receipt; losing it
  /// makes incoming messages count as unread even while open — and ends the
  /// outgoing typing burst (C1).
  void setAppFocused(bool focused) {
    if (_appFocused == focused) return;
    _appFocused = focused;
    if (!focused) {
      _stopTypingBurst();
      return;
    }
    final peer = _selectedPeer;
    final group = _selectedGroup;
    if (peer != null) {
      _clearUnread('dm:$peer');
      final upTo = _computeUpTo(peer);
      if (upTo != null) sendReadReceipt(peer, upTo);
    } else if (group != null) {
      _clearUnread('group:$group');
    }
    _notify();
  }

  void _clearUnread(String key) {
    final previous = _unread[key];
    if (previous == null || (previous.count == 0 && !previous.mention)) return;
    _unread[key] = const UnreadEntry();
  }

  /// Applies the C7 unread rules for one incoming message. The wire note
  /// runs before decryption (mention unknown yet); a later note with the
  /// decrypted body patches the mention flag without double-counting.
  void _noteIncoming({
    required String key,
    required String dedupe,
    required bool isOpen,
    required bool mention,
  }) {
    final alreadyCounted = _unreadCounted.contains(dedupe);
    if (mention && alreadyCounted) {
      final entry = _unread[key];
      if (entry != null && !entry.mention) {
        _unread[key] = entry.copyWith(mention: true);
        _notify();
      }
      return;
    }
    // A mention of me always counts — even when the conversation is open.
    if (!(mention || !isOpen || !_appFocused)) return;
    if (alreadyCounted) return;
    _unreadCounted.add(dedupe);
    final previous = _unread[key] ?? const UnreadEntry();
    _unread[key] = UnreadEntry(
      count: previous.count + 1,
      mention: previous.mention || mention,
    );
    _notify();
  }

  bool _mentionsMeIn(
    String? body, {
    required bool decryptionFailed,
    required bool allowAll,
  }) {
    final me = _me;
    if (body == null || decryptionFailed || me == null) return false;
    return mentionsMe(body, _knownUsernames(), me.username, allowAll);
  }

  /// Directory snapshot + roster + self, the mention candidate set (C8).
  List<String> _knownUsernames() => <String>{
    ..._directory,
    for (final user in _users) user.username,
    if (_me != null) _me!.username,
  }.toList();

  void _noteIncomingPrivate(
    PrivateMessage wire, {
    String? body,
    bool decryptionFailed = false,
    required bool isOwn,
  }) {
    if (isOwn) return;
    final isOpen = _selectedPeer == wire.fromUsername;
    _noteIncoming(
      key: 'dm:${wire.fromUsername}',
      dedupe: wire.dedupeKey,
      isOpen: isOpen,
      mention: _mentionsMeIn(body, decryptionFailed: decryptionFailed, allowAll: false),
    );
    if (isOpen && _appFocused) {
      final upTo = _computeUpTo(wire.fromUsername);
      sendReadReceipt(wire.fromUsername, math.max(upTo ?? 0, wire.timestamp));
    }
  }

  void _noteIncomingGroup(
    GroupMessage wire, {
    String? body,
    bool decryptionFailed = false,
    required bool isOwn,
  }) {
    if (isOwn) return;
    _noteIncoming(
      key: 'group:${wire.groupId}',
      dedupe: wire.dedupeKey,
      isOpen: _selectedGroup == wire.groupId,
      mention: _mentionsMeIn(body, decryptionFailed: decryptionFailed, allowAll: true),
    );
  }

  // ── Reactions (C5) ─────────────────────────────────────────────────────

  /// Optimistically toggles our reaction on [targetId] and emits
  /// `message:react`; a `message_rejected` rolls the local state back.
  void toggleReaction(ConversationTarget target, String targetId, String emoji) {
    final me = _me;
    if (me == null) return;
    final current = _reactions[targetId]?[emoji] ?? const <String>{};
    final active = !current.contains(me.username);
    _enqueueOp(() => _setReaction(targetId, emoji, me.username, !active));
    _setReaction(targetId, emoji, me.username, active);
    _socket.sendReact(
      MessageReactPayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        targetId: targetId,
        emoji: emoji,
        active: active,
      ),
    );
  }

  void _handleMessageReacted(MessageReactedPayload payload) {
    _setReaction(payload.targetId, payload.emoji, payload.fromUsername, payload.active);
  }

  /// Aggregates one reaction change: emoji → set of usernames.
  void _setReaction(String targetId, String emoji, String username, bool active) {
    final existing = _reactions[targetId] ?? const <String, Set<String>>{};
    final merged = <String, Set<String>>{
      for (final entry in existing.entries)
        entry.key: Set<String>.of(entry.value),
    };
    final reactors = merged.putIfAbsent(emoji, () => <String>{});
    if (active) {
      reactors.add(username);
    } else {
      reactors.remove(username);
    }
    if (reactors.isEmpty) merged.remove(emoji);
    _reactions[targetId] = merged;
    _notify();
  }

  // ── Edit / delete (C6) ────────────────────────────────────────────────

  List<DecryptedMessage> _allPrivateMessages() {
    final result = <DecryptedMessage>[];
    for (final bucket in _privateByPeer.values) {
      for (final entry in bucket) {
        result.add(entry.value);
      }
    }
    return result;
  }

  List<DecryptedGroupMessage> _allGroupMessages() {
    final result = <DecryptedGroupMessage>[];
    for (final bucket in _groupByGroup.values) {
      for (final entry in bucket) {
        result.add(entry.value);
      }
    }
    return result;
  }

  void _applyDisappearing(String key, int seconds) {
    if (key.startsWith('group:')) {
      final groupId = key.substring('group:'.length);
      final index = _groups.indexWhere((group) => group.groupId == groupId);
      if (index == -1) return;
      final current = _groups[index];
      if (current.disappearing == seconds) return;
      _groups[index] = current.copyWith(disappearing: seconds);
      return;
    }
    if (_dmDisappearing[key] == seconds) return;
    _dmDisappearing[key] = seconds;
  }

  DecryptedMessage? _privateById(String id) {
    if (id.isEmpty) return null;
    for (final bucket in _privateByPeer.values) {
      for (final entry in bucket) {
        if (entry.value.id == id) return entry.value;
      }
    }
    return null;
  }

  DecryptedGroupMessage? _groupById(String id) {
    if (id.isEmpty) return null;
    for (final bucket in _groupByGroup.values) {
      for (final entry in bucket) {
        if (entry.value.id == id) return entry.value;
      }
    }
    return null;
  }

  /// Re-encrypts [body] and emits `message:edit` for an own text message.
  /// The new body applies optimistically; `message_rejected` restores the
  /// original content. Media, tombstones and foreign messages are refused.
  Future<bool> editMessage(
    ConversationTarget target,
    String targetId,
    String body, {
    Map<String, dynamic>? reply,
  }) async {
    String? originalBody;
    Map<String, dynamic>? originalReply;
    bool originalEdited;
    if (target.isGroup) {
      final original = _groupById(targetId);
      if (original == null ||
          !original.isOwn ||
          original.media != null ||
          original.poll != null ||
          original.deleted) {
        return false;
      }
      originalBody = original.body;
      originalReply = original.reply;
      originalEdited = original.edited;
    } else {
      final original = _privateById(targetId);
      if (original == null ||
          !original.isOwn ||
          original.media != null ||
          original.poll != null ||
          original.deleted) {
        return false;
      }
      originalBody = original.body;
      originalReply = original.reply;
      originalEdited = original.edited;
    }

    final appliedReply = reply ?? originalReply;
    void rollback() {
      _applyEdit(
        targetId,
        body: originalBody ?? '',
        reply: originalReply,
        edited: originalEdited,
      );
    }

    try {
      final envelope = wrapTextEnvelope(body, appliedReply);

      if (target.isDm) {
        final peer = target.username!;
        final ready = await _e2ee.waitForSharedKey(
          peer,
          timeoutMs: _sharedKeyTimeoutMs,
        );
        if (!ready) {
          _showError('Secure session not ready. Please try again.');
          return false;
        }
        final payload = await _e2ee.encrypt(peer, envelope);
        _enqueueOp(rollback);
        _applyEdit(targetId, body: body, reply: appliedReply, edited: true);
        _socket.sendEdit(
          MessageEditPayload(
            to: peer,
            targetId: targetId,
            ciphertext: payload.ciphertext,
            iv: payload.iv,
          ),
        );
        return true;
      }

      final groupId = target.groupId!;
      final me = _me;
      final groupIndex = _groups.indexWhere((g) => g.groupId == groupId);
      if (me == null || groupIndex == -1) return false;
      final recipients = <String>[
        for (final member in _groups[groupIndex].members)
          if (member.username != me.username && _e2ee.hasSharedKey(member.username))
            member.username,
      ];
      if (recipients.isEmpty) {
        _showError('Secure session not ready. Please try again.');
        return false;
      }

      // One ciphertext decrypts with exactly one pairwise key, so each
      // member gets their own copy — the same scheme a group send uses.
      final copies = <EncryptedPayload>[];
      for (final member in recipients) {
        copies.add(await _e2ee.encrypt(member, envelope));
      }
      _enqueueOp(rollback);
      for (var i = 1; i < copies.length; i++) {
        _enqueueOp(_noopOp);
      }
      _applyEdit(targetId, body: body, reply: appliedReply, edited: true);
      for (final copy in copies) {
        _socket.sendEdit(
          MessageEditPayload(
            groupId: groupId,
            targetId: targetId,
            ciphertext: copy.ciphertext,
            iv: copy.iv,
          ),
        );
      }
      return true;
    } catch (error) {
      debugPrint('Failed to send message: $error');
      _showError('Failed to send message. Please try again.');
      return false;
    }
  }

  /// Emits `message:delete` for an own message and tombstones it locally
  /// (C6); `message_rejected` restores the original content.
  void deleteMessage(ConversationTarget target, String targetId) {
    String? originalBody;
    Map<String, dynamic>? originalReply;
    bool originalEdited;
    if (target.isGroup) {
      final original = _groupById(targetId);
      if (original == null || !original.isOwn || original.deleted) return;
      originalBody = original.body;
      originalReply = original.reply;
      originalEdited = original.edited;
    } else {
      final original = _privateById(targetId);
      if (original == null || !original.isOwn || original.deleted) return;
      originalBody = original.body;
      originalReply = original.reply;
      originalEdited = original.edited;
    }

    _enqueueOp(() {
      _applyEdit(
        targetId,
        body: originalBody ?? '',
        reply: originalReply,
        edited: originalEdited,
      );
      _applyDeleted(targetId, false);
    });
    _applyDeleted(targetId, true);
    final me = _me;
    _socket.sendDelete(
      MessageDeletePayload(
        to: target.isDm ? target.username : null,
        groupId: target.isGroup ? target.groupId : null,
        targetId: targetId,
        // Item 12.2: group deletes carry the declared author; the relay
        // cross-checks it against remembered authorship.
        from: target.isGroup ? me?.username : null,
      ),
    );
  }

  Future<void> _handleMessageEdited(MessageEditedPayload payload) async {
    final targetIsGroup = payload.groupId != null;
    final Object? original = targetIsGroup
        ? _groupById(payload.targetId)
        : _privateById(payload.targetId);
    final isOwnText = switch (original) {
      DecryptedMessage(:final fromUsername, :final media, :final poll, :final deleted) =>
        fromUsername == payload.fromUsername &&
            media == null &&
            poll == null &&
            !deleted,
      DecryptedGroupMessage(:final fromUsername, :final media, :final poll, :final deleted) =>
        fromUsername == payload.fromUsername &&
            media == null &&
            poll == null &&
            !deleted,
      _ => false,
    };
    // The relay is stateless: only the original author may edit, and only
    // when the original was a text message (spec B author enforcement).
    if (!isOwnText) return;

    try {
      final plaintext = await _e2ee.decrypt(
        payload.fromUsername,
        payload.ciphertext,
        payload.iv,
      );
      if (_disposed) return;
      final parsed = parseEnvelope(plaintext);
      if (parsed.isMedia || parsed.isPoll) return;
      final body = parsed.isText ? parsed.text! : plaintext;
      _applyEdit(
        payload.targetId,
        body: body,
        reply: parsed.isText ? parsed.reply : null,
        edited: true,
      );
    } catch (_) {
      // The shared key vanished mid-flight; keep the original content.
    }
  }

  void _handleMessageDeleted(MessageDeletedPayload payload) {
    final targetIsGroup = payload.groupId != null;
    final Object? original = targetIsGroup
        ? _groupById(payload.targetId)
        : _privateById(payload.targetId);
    // Item 15.1: no actor-vs-author check — the relay authorizes every
    // redact (author/moderator in groups, either participant in a DM), so a
    // peer- or moderator-actor broadcast is legitimate by construction. The
    // old author-match guard swallowed those (recipient burns, moderator
    // deletes). Idempotence only.
    final owned = switch (original) {
      DecryptedMessage(:final deleted) => !deleted,
      DecryptedGroupMessage(:final deleted) => !deleted,
      _ => false,
    };
    if (!owned) return;
    if (original is DecryptedMessage || original is DecryptedGroupMessage) {
      final key = conversationKeyOfMessage(original as dynamic);
      final next = clearPinForMessage(_pinned, key, payload.targetId);
      if (!identical(next, _pinned)) _pinned = next;
    }
    _applyDeleted(payload.targetId, true);
  }

  /// Replaces body/reply/edited on the message with [targetId] (both
  /// stores); returns whether anything matched.
  bool _applyEdit(
    String targetId, {
    required String body,
    required Map<String, dynamic>? reply,
    required bool edited,
  }) {
    var changed = false;
    for (final bucket in _privateByPeer.values) {
      for (var i = 0; i < bucket.length; i++) {
        final entry = bucket[i];
        if (entry.value.id != targetId) continue;
        bucket[i] = _Entry<DecryptedMessage>(
          entry.key,
          entry.value.copyWith(body: body, reply: reply, edited: edited),
        );
        changed = true;
      }
    }
    for (final bucket in _groupByGroup.values) {
      for (var i = 0; i < bucket.length; i++) {
        final entry = bucket[i];
        if (entry.value.id != targetId) continue;
        bucket[i] = _Entry<DecryptedGroupMessage>(
          entry.key,
          entry.value.copyWith(body: body, reply: reply, edited: edited),
        );
        changed = true;
      }
    }
    if (changed) _notify();
    return changed;
  }

  /// Flips the tombstone flag on the message with [targetId].
  bool _applyDeleted(String targetId, bool deleted) {
    var changed = false;
    for (final bucket in _privateByPeer.values) {
      for (var i = 0; i < bucket.length; i++) {
        final entry = bucket[i];
        if (entry.value.id != targetId) continue;
        bucket[i] = _Entry<DecryptedMessage>(entry.key, entry.value.copyWith(deleted: deleted));
        changed = true;
      }
    }
    for (final bucket in _groupByGroup.values) {
      for (var i = 0; i < bucket.length; i++) {
        final entry = bucket[i];
        if (entry.value.id != targetId) continue;
        bucket[i] = _Entry<DecryptedGroupMessage>(
          entry.key,
          entry.value.copyWith(deleted: deleted),
        );
        changed = true;
      }
    }
    if (changed) _notify();
    return changed;
  }

  // ── Profiles (C9) ──────────────────────────────────────────────────────

  /// Validates and emits `profile:update` for the signed-in user, applying
  /// the new values optimistically (rollback on `message_rejected`).
  /// Returns false without sending when either field fails validation —
  /// the editor renders those errors inline.
  bool updateProfile(String rawDisplayName, String rawStatus) {
    final me = _me;
    if (me == null) return false;
    final validation = validateProfile(rawDisplayName, rawStatus);
    if (!validation.isValid) return false;
    final previous = _profiles[me.username] ?? ProfileEntry(
      username: me.username,
      displayName: me.username,
      status: '',
    );
    _enqueueOp(() {
      _setProfile(
        me.username,
        previous.displayName ?? me.username,
        previous.status ?? '',
      );
    });
    _setProfile(me.username, validation.displayName, validation.status);
    _socket.sendProfileUpdate(
      ProfileUpdatePayload(
        displayName: validation.displayName,
        status: validation.status,
      ),
    );
    return true;
  }

  void _handleProfileUpdated(ProfileUpdatedPayload payload) {
    _setProfile(payload.username, payload.displayName, payload.status);
  }

  void _setProfile(String username, String displayName, String status) {
    _profiles[username] = ProfileEntry(
      username: username,
      displayName: displayName,
      status: status,
    );
    _notify();
  }

  /// Seeds profiles from roster snapshots (display name falls back to the
  /// username so `displayNameOf` never has to look at the raw entry).
  void _seedProfiles(Iterable<ProfileEntry> entries) {
    var changed = false;
    for (final entry in entries) {
      _profiles[entry.username] = entry;
      changed = true;
    }
    if (changed) _notify();
  }

  // ── Optimistic ops ─────────────────────────────────────────────────────

  void _enqueueOp(void Function() undo) {
    final now = DateTime.now().millisecondsSinceEpoch;
    _pendingOps.removeWhere((op) => now - op.at > _pendingOpTtlMs);
    _pendingOps.add(_PendingOp(now, undo));
  }

  void _runLatestPendingOp() {
    final now = DateTime.now().millisecondsSinceEpoch;
    _pendingOps.removeWhere((op) => now - op.at > _pendingOpTtlMs);
    if (_pendingOps.isEmpty) return;
    // Newest first: a rejection lands within one round-trip of its emit, so
    // the most recent pending op is almost always the one being rejected.
    _pendingOps.removeLast().undo();
  }

  // ── Errors ─────────────────────────────────────────────────────────────

  /// Shows [message] and clears it automatically after the error delay.
  void showError(String message) => _showError(message);

  /// Clears the current error immediately.
  void clearError() {
    _errorTimer?.cancel();
    _errorTimer = null;
    _error = null;
    _notify();
  }

  void _showError(String message) {
    if (message.isEmpty) return;
    _error = message;
    _errorTimer?.cancel();
    _errorTimer = Timer(_errorClearDelay, () {
      _errorTimer = null;
      _error = null;
      _notify();
    });
    _notify();
  }

  // ── Listener wiring ────────────────────────────────────────────────────

  void _listen() {
    _subscriptions.addAll(<Unsubscribe>[
      _socket.onConnect(_handleConnect),
      _socket.onDisconnect(_handleDisconnect),
      _socket.onConnectError(_handleConnectError),
      _socket.onReconnectAttempt(_handleReconnectAttempt),
      _socket.onLoginSuccess(_handleAuthSuccess),
      _socket.onLoginError(_handleAuthFailure),
      _socket.onRegisterSuccess(_handleAuthSuccess),
      _socket.onRegisterError(_handleAuthFailure),
      _socket.onUserJoined(_handleUserJoined),
      _socket.onUserLeft(_handleUserLeft),
      _socket.onActiveUsers(_handleActiveUsers),
      _socket.onPresenceUpdate(_handlePresenceUpdate),
      _socket.onActiveGroups(_handleActiveGroups),
      _socket.onE2eePublicKey(_handleE2eePublicKey),
      _socket.onE2eeMlkemCt(_handleE2eeMlkemCt),
      _socket.onPrivateMessage(_handlePrivateMessage),
      _socket.onGroupCreated(_handleGroupCreated),
      _socket.onGroupCreatedError(_handleGroupError),
      _socket.onGroupMessage(_handleGroupMessage),
      _socket.onGroupMessageDeliveryFailed(_handleGroupError),
      _socket.onUsersDirectory(_handleUsersDirectory),
      _socket.onGroupMemberRemoved(_handleGroupMemberRemoved),
      _socket.onGroupKickTally(_handleKickTally),
      _socket.onDeliveryFailed(_handleDeliveryFailed),
      _socket.onMessageRejected(_handleMessageRejected),
      _socket.onError(_handleErrorEvent),
      _socket.onMediaToken(_handleMediaToken),
      _socket.onTypingChanged(_handleTypingChanged),
      _socket.onReceiptRead(_handleReceiptRead),
      _socket.onMessageReacted(_handleMessageReacted),
      _socket.onMessageEdited(_handleMessageEdited),
      _socket.onMessageDeleted(_handleMessageDeleted),
      _socket.onProfileUpdated(_handleProfileUpdated),
      _socket.onPollVoted(_handlePollVoted),
      _socket.onPollClosed(_handlePollClosed),
      _socket.onGroupInviteCreated((_) {}),
      _socket.onGroupInviteListResult(_handleInviteListResult),
      _socket.onGroupJoined(_handleJoinResult),
      _socket.onGroupJoinError(_handleJoinError),
      _socket.onGroupJoinRequested(_handleJoinRequested),
      _socket.onGroupJoinRequestsResult(_handleJoinRequestsResult),
      _socket.onGroupJoinDecided(_handleJoinDecided),
      _socket.onReportAcked(_handleReportAcked),
      _socket.onGroupUpdated(_handleGroupUpdated),
      _socket.onGroupSelfDestructChanged(_handleGroupSelfDestructChanged),
      _socket.onGroupDeleted(_handleGroupDeleted),
      _socket.onNotifPrefsResult(_handleNotifPrefsResult),
      _socket.onStarredResult(_handleStarredResult),
      _socket.onGroupHistoryResult(_handleGroupHistoryResult),
      _socket.onMessagePinned(_handleMessagePinned),
      _socket.onDisappearingChanged(_handleDisappearingChanged),
      _socket.onNotice(_handleNotice),
      _socket.onCallOffer(_handleCallOffer),
      _socket.onCallAnswer(_handleCallAnswer),
      _socket.onCallIce(_handleCallIce),
      _socket.onCallEnd(_handleCallHangup),
      _socket.onCallReject(_handleCallHangup),
      _socket.onGroupCallRoster(_handleGroupCallRoster),
      _socket.onGroupCallJoined(_handleGroupCallJoined),
      _socket.onGroupCallLeft(_handleGroupCallLeft),
      _socket.onGroupCallOffer(_handleGroupCallOffer),
      _socket.onGroupCallAnswer(_handleGroupCallAnswer),
      _socket.onGroupCallIce(_handleGroupCallIce),
      _socket.onGroupCallSfuCredentials(_handleGroupCallSfuCredentials),
      _socket.onCallChat(_handleCallChat),
      _socket.onGroupCallChat(_handleGroupCallChat),
      _socket.onCallHand(_handleCallHand),
      _socket.onGroupCallHand(_handleGroupCallHand),
      _socket.onGroupCallHandState(_handleGroupCallHandState),
      _socket.onGroupCallKey((relay) => unawaited(_handleGroupCallKey(relay))),
      // Item 14: linked-device session + revocation kick.
      _socket.onDeviceLoginSuccess(_handleDeviceLoginSuccess),
      _socket.onDeviceRevoked(_handleDeviceRevoked),
    ]);
  }

  // ── Connection lifecycle handlers ──────────────────────────────────────

  void _handleConnect() {
    _connectionStatus = ConnectionStatus.connected;
    final credentials = _credentials;
    if (credentials != null && _me != null) {
      // Re-authenticate so the server can reattach the existing session
      // (mirrors the `connect` handler in ChatContext.tsx).
      final deviceId = DeviceIdentity.getDeviceId();
      const name = DeviceIdentity.deviceName;
      switch (credentials) {
        case _GuestCredentials(:final username):
          _pendingGuest = username;
          _socket.sendUserJoin(
            UserJoinPayload(username: username, deviceId: deviceId, name: name),
          );
        case _LoginCredentials(:final username, :final password, :final pin):
          _socket.sendLogin(
            LoginPayload(
              username: username,
              password: password,
              pin: pin,
              deviceId: deviceId,
              name: name,
            ),
          );
      }
    } else if (credentials == null && _me == null) {
      // Item 14: an already-linked install re-authenticates with its device
      // signature — first boot and every reconnect alike.
      unawaited(_deviceLoginIfLinked());
    }
    _notify();
  }

  /// Emits `device:login` from the persisted linked-device record, if this
  /// install has one. No record → nothing (the auth screen stays up).
  Future<void> _deviceLoginIfLinked() async {
    final record = await LinkedDeviceStore.load();
    if (record == null || _disposed || _me != null || !_socket.isConnected) {
      return;
    }
    try {
      final signKey = importDeviceSigningKey(record.sigPrivHex);
      final ts = DateTime.now().millisecondsSinceEpoch;
      _socket.sendDeviceLogin(
        DeviceLoginPayload(
          deviceId: record.deviceId,
          ts: ts,
          sig: signDeviceMessage(signKey, deviceLoginMessage(record.deviceId, ts)),
        ),
      );
    } catch (_) {
      // Corrupt record: drop it so the auth screen is not blocked forever.
      unawaited(LinkedDeviceStore.clear());
    }
  }

  void _handleDisconnect() {
    _connectionStatus = ConnectionStatus.disconnected;
    // Indicators can't survive a dead socket; drop local typing state too.
    _stopTypingBurst();
    _clearTypingIndicators();
    // The server drops our roster entry on disconnect, so a live group call
    // cannot continue either; release media without emitting a leave.
    if (_groupCallState != GroupCallState.idle) unawaited(_cleanupGroupCall());
    _notify();
  }

  void _handleConnectError() {
    _connectionStatus = ConnectionStatus.disconnected;
    _notify();
  }

  void _handleReconnectAttempt() {
    _connectionStatus = ConnectionStatus.connecting;
    _notify();
  }

  // ── Auth handlers ──────────────────────────────────────────────────────

  void _handleAuthSuccess(AuthResult result) {
    if (result is! AuthSuccess) return;
    _pendingGuest = null;
    unawaited(QuickLoginStore.onAuthSuccess(result.username));
    _me = ActiveUser(
      userId: result.userId,
      username: result.username,
      isGuest: false,
    );
    _syncOwnUsername();
    _isLoading = false;
    _notify();
    // Item 14: the self row exists now (auth carried the deviceId) — seed
    // the device list and hand the bridge's token to the server.
    _devices.refresh();
    unawaited(_maybeRegisterPushToken());
  }

  // ── Item 14: linked-device session handlers ────────────────────────────

  void _handleDeviceLoginSuccess(DeviceLoginSuccessPayload payload) {
    _pendingGuest = null;
    unawaited(QuickLoginStore.onAuthSuccess(payload.username));
    _me = ActiveUser(
      userId: payload.userId,
      username: payload.username,
      isGuest: false,
    );
    _syncOwnUsername();
    _isLoading = false;
    _devices.handleLoginSuccess(payload);
    _notify();
    unawaited(_maybeRegisterPushToken());
  }

  void _handleDeviceRevoked(DeviceRevokePayload payload) {
    final selfId = DeviceIdentity.getDeviceId();
    unawaited(() async {
      final record = await LinkedDeviceStore.load();
      if (_disposed) return;
      final ours = payload.deviceId == selfId || record?.deviceId == payload.deviceId;
      if (!ours) return;
      // logout() wipes `_error`, so the kick message must come after it.
      logout();
      _showError('This device was revoked.');
    }());
  }

  void _handleAuthFailure(AuthResult result) {
    if (result is! AuthFailure) return;
    QuickLoginStore.onAuthFailure();
    _isLoading = false;
    _showError(friendlyReason(result.reason.isEmpty ? 'internal_error' : result.reason));
  }

  // ── Roster handlers ────────────────────────────────────────────────────

  void _handleUserJoined(UserInfo user) {
    final pending = _pendingGuest;
    if (pending != null && user.username == pending) {
      _pendingGuest = null;
      _me = ActiveUser(
        userId: user.userId,
        username: user.username,
        isGuest: true,
      );
      _syncOwnUsername();
      _isLoading = false;
      // Item 14: a guest join with a deviceId creates the self row too.
      _devices.refresh();
      unawaited(_maybeRegisterPushToken());
    }
    if (!_directory.contains(user.username)) _directory.add(user.username);
    _upsertUser(user);
    _seedProfiles(<ProfileEntry>[
      ProfileEntry(
        username: user.username,
        displayName: user.displayName ?? user.username,
        status: user.status ?? '',
      ),
    ]);

    final me = _me;
    if (me != null && user.username == me.username) return;

    // A rejoining peer may have a fresh keypair; drop any stale shared key so
    // sends wait for the new exchange instead of using an unusable key.
    _e2ee.forgetSharedKey(user.username);
    final myUsername = me?.username;
    if (myUsername != null && myUsername.isNotEmpty) {
      // Keep our self key available for group self-decryption.
      unawaited(_ignoreErrors(_e2ee.ensureSelfKey(myUsername)));
    }
    _sendPublicKeyTo(user.username);
  }

  void _handleUserLeft(UserLeftPayload payload) {
    _users.removeWhere((user) => user.userId == payload.userId);
    _notify();
  }

  void _handleActiveUsers(List<UserInfo> users) {
    _users = List<UserInfo>.of(users);
    _seedProfiles(<ProfileEntry>[
      for (final user in users)
        ProfileEntry(
          username: user.username,
          displayName: user.displayName ?? user.username,
          status: user.status ?? '',
        ),
    ]);
    _notify();
    // Include ourselves: the server relays the key back to our own room,
    // which gives us the self shared key used to decrypt our own group
    // echoes (mirrors ChatContext.tsx).
    _syncOwnUsername();
    for (final user in users) {
      _sendPublicKeyTo(user.username);
    }
  }

  void _handlePresenceUpdate(PresenceUpdatePayload payload) {
    final index = _users.indexWhere((user) => user.userId == payload.userId);
    if (index == -1) return;
    final existing = _users[index];
    _users[index] = UserInfo(
      userId: existing.userId,
      username: existing.username,
      socketId: existing.socketId,
      joinedAt: existing.joinedAt,
      lastActiveAt: payload.lastActiveAt,
      displayName: existing.displayName,
      status: existing.status,
    );
    _notify();
  }

  void _handleActiveGroups(List<GroupInfo> groups) {
    _groups = List<GroupInfo>.of(groups);
    // The server re-sends the active tallies right after this snapshot.
    _kickTallies.clear();
    _seedProfiles(_memberProfiles(groups));
    _notify();
  }

  void _handleUsersDirectory(List<String> names) {
    _directory = List<String>.of(names);
    _notify();
  }

  void _handleGroupCreated(GroupInfo group) {
    // Full group state — re-sent on create and every membership change; replace on same id.
    final index = _groups.indexWhere((g) => g.groupId == group.groupId);
    final previous = index == -1 ? null : _groups[index];
    final membershipChanged =
        previous == null || previous.members.length != group.members.length;
    if (index == -1) {
      _groups.add(group);
    } else {
      _groups[index] = group;
    }
    _seedProfiles(_memberProfiles(<GroupInfo>[group]));
    _notify();
    // Membership changed: each avatar-holding member pushes once so fresh
    // members receive it (item 10.1).
    if (membershipChanged) _announceAvatarToGroup(group);
  }

  /// Group members only carry a profile when one is set (web mirrors this
  /// filter); unprofiled members must not clobber known profiles.
  static List<ProfileEntry> _memberProfiles(List<GroupInfo> groups) {
    final entries = <ProfileEntry>[];
    for (final group in groups) {
      for (final member in group.members) {
        final displayName = member.displayName;
        if (displayName == null) continue;
        entries.add(
          ProfileEntry(username: member.username, displayName: displayName, status: ''),
        );
      }
    }
    return entries;
  }

  void _handleGroupMemberRemoved(GroupMemberRemovedPayload payload) {
    if (payload.username != _me?.username) {
      // Only the removed user is targeted; everyone else updates through the
      // re-sent `group:created`.
      _notify();
      return;
    }
    final index = _groups.indexWhere((g) => g.groupId == payload.groupId);
    final name = index == -1 ? null : _groups[index].name;
    if (index != -1) _groups.removeAt(index);
    _kickTallies.remove(payload.groupId);
    if (_selectedGroup == payload.groupId) _selectedGroup = null;
    _showError(
      payload.reason == 'kicked'
          ? 'You were voted out of ${name ?? 'the group'}.'
          : 'You were removed from ${name ?? 'the group'}.',
    );
  }

  void _handleKickTally(KickTally tally) {
    _kickTallies[tally.groupId] = tally;
    _notify();
  }

  void _upsertUser(UserInfo user) {
    // `user:joined` is re-emitted on reconnect, so upsert instead of append.
    final index = _users.indexWhere((u) => u.userId == user.userId);
    if (index == -1) {
      _users.add(user);
    } else {
      _users[index] = user;
    }
    _notify();
  }

  // ── E2EE handlers ──────────────────────────────────────────────────────

  void _sendPublicKeyTo(String to) {
    unawaited(_emitPublicKey(to));
  }

  Future<void> _emitPublicKey(String to) async {
    try {
      final publicKey = await _e2ee.getPublicKey();
      final mlkemPublicKey = await _e2ee.getPqPublicKey();
      if (_disposed) return;
      // Register the ciphertext sender before the public key goes out so an
      // encapsulation triggered by the peer's reply can always reach the wire.
      _e2ee.registerMlkemCtSender(to, (ct) {
        if (_disposed) return;
        _socket.sendE2eeMlkemCt(
          E2eeMlkemCtPayload(to: to, ciphertext: base64Encode(ct)),
        );
      });
      _socket.sendE2eePublicKey(
        E2eePublicKeyPayload(
          to: to,
          publicKey: publicKey,
          mlkemPublicKey: mlkemPublicKey,
        ),
      );
    } catch (_) {
      // Key generation failure surfaces later as a send error.
    }
  }

  /// Keeps the E2EE session's notion of our username in sync with the roster;
  /// protocol v1 uses it to pick the ML-KEM initiator deterministically.
  void _syncOwnUsername() {
    final username = _me?.username;
    if (username != null && username.isNotEmpty) {
      _e2ee.setOwnUsername(username);
    }
  }

  Future<void> _handleE2eePublicKey(E2eePublicKeyRelay relay) async {
    _syncOwnUsername();
    try {
      await _e2ee.deriveSharedSecret(relay.fromUsername, relay.publicKey);
    } catch (_) {
      return;
    }
    final mlkemPublicKey = relay.mlkemPublicKey;
    if (mlkemPublicKey != null && mlkemPublicKey.isNotEmpty) {
      // Wire the ciphertext transport before handling the key: if this side
      // is the protocol-v1 initiator it may encapsulate immediately.
      _e2ee.registerMlkemCtSender(relay.fromUsername, (ct) {
        if (_disposed) return;
        _socket.sendE2eeMlkemCt(
          E2eeMlkemCtPayload(
            to: relay.fromUsername,
            ciphertext: base64Encode(ct),
          ),
        );
      });
      try {
        await _e2ee.handlePeerPqPublicKey(relay.fromUsername, mlkemPublicKey);
      } catch (_) {
        // Malformed peer key: keep the ECDH-only session usable.
      }
    }
    // The key we were waiting for may have just arrived.
    _retryPendingDecryptions();
  }

  Future<void> _handleE2eeMlkemCt(E2eeMlkemCtRelay relay) async {
    _syncOwnUsername();
    await _ignoreErrors(
      _e2ee.handleMlkemCiphertext(relay.fromUsername, relay.ciphertext),
    );
    // Hybrid keys only affect new sends; queued messages already decrypted
    // with the ECDH-only key are unaffected.
  }

  // ── Private message handling ───────────────────────────────────────────

  void _handlePrivateMessage(PrivateMessage message) {
    final me = _me;
    final isOwn = me != null && message.from == me.userId;
    // Item 12.4: drop inbound traffic from blocked senders before any
    // decryption work — the ciphertext never reaches the store.
    if (!isOwn && _blocked.contains(message.fromUsername)) return;
    // Our own echoed message is encrypted with the recipient's shared key,
    // not with our self key.
    final decryptWith = isOwn ? message.toUsername : message.fromUsername;
    final pending = _PendingPrivate(
      key: message.dedupeKey,
      wire: message,
      decryptWith: decryptWith,
      isOwn: isOwn,
    );
    _pendingPrivate[pending.key] = pending;

    if (_e2ee.hasSharedKey(decryptWith)) {
      unawaited(_resolvePrivate(pending));
      return;
    }
    // No key in memory yet: show the deferred placeholder immediately and
    // re-check once persisted keys finish loading — a flushed message from
    // a previous session decrypts right after that. Otherwise the ciphertext
    // waits for the key exchange.
    final built = _privateMessage(
      wire: message,
      isOwn: isOwn,
      plaintext: '[Encrypted]',
      decryptionFailed: true,
    );
    if (!purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
      _pendingPrivate.remove(pending.key);
      return;
    }
    _upsertPrivate(pending, built);
    _noteIncomingPrivate(message, isOwn: isOwn);
    unawaited(_resolveAfterLoad(pending));
  }

  /// Re-checks a deferred ciphertext after the persisted peer keys load:
  /// resolves it when a key is now available, otherwise leaves it pending
  /// for the live key exchange.
  Future<void> _resolveAfterLoad(_PendingPrivate pending) async {
    await _e2ee.ensureLoaded();
    if (_disposed) return;
    if (!_pendingPrivate.containsKey(pending.key)) return;
    if (!_e2ee.hasSharedKey(pending.decryptWith)) return;
    await _resolvePrivate(pending);
  }

  Future<void> _resolvePrivate(_PendingPrivate pending) async {
    if (_disposed) return;
    if (!_e2ee.hasSharedKey(pending.decryptWith)) return;
    try {
      final plaintext = await _e2ee.decrypt(
        pending.decryptWith,
        pending.wire.ciphertext,
        pending.wire.iv,
      );
      if (_disposed) return;
      // Avatar envelopes divert into the local mapping: never a bubble,
      // never unread, never a notification (item 10.1).
      if (_ingestAvatar(plaintext, pending.wire.fromUsername)) {
        _pendingPrivate.remove(pending.key);
        _removePrivatePlaceholder(pending);
        return;
      }
      final built = _privateMessage(
        wire: pending.wire,
        isOwn: pending.isOwn,
        plaintext: plaintext,
        decryptionFailed: false,
      );
      if (!purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
        _pendingPrivate.remove(pending.key);
        return;
      }
      _pendingPrivate.remove(pending.key);
      _upsertPrivate(pending, built);
      // The decrypted body may reveal a mention the wire note couldn't see.
      _noteIncomingPrivate(
        pending.wire,
        body: _mentionBodyOf(plaintext, decryptionFailed: false),
        decryptionFailed: false,
        isOwn: pending.isOwn,
      );
    } catch (error) {
      if (_disposed) return;
      // The shared key vanished mid-flight (peer rejoin) or has not
      // arrived yet; keep waiting.
      if (error is StateError) return;
      final built = _privateMessage(
        wire: pending.wire,
        isOwn: pending.isOwn,
        plaintext: '[Decryption failed]',
        decryptionFailed: true,
      );
      if (!purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
        _pendingPrivate.remove(pending.key);
        return;
      }
      // Keep the pending entry: a hybrid key derived later in this session
      // may still open the message — the placeholder flips on success.
      _upsertPrivate(pending, built);
      _noteIncomingPrivate(pending.wire, decryptionFailed: true, isOwn: pending.isOwn);
    }
  }

  void _upsertPrivate(_PendingPrivate pending, DecryptedMessage message) {
    _upsert(_privateByPeer, message.peerUsername, pending.key, message);
  }

  /// Diverts a decrypted avatar envelope into the local mapping (item 10.1).
  /// Returns true when [plaintext] was an avatar envelope — callers must
  /// then skip the message flow entirely.
  bool _ingestAvatar(String plaintext, String sender) {
    final entry = parseAvatarEnvelope(plaintext);
    if (entry == null) return false;
    _avatars.put(sender, entry);
    _notify();
    return true;
  }

  /// Drops the deferred `[Encrypted]` placeholder a divert replaced: the
  /// avatar announcement is not a message and must not linger as a bubble.
  void _removePrivatePlaceholder(_PendingPrivate pending) {
    final bucket = pending.isOwn ? pending.wire.toUsername : pending.wire.fromUsername;
    _removeFailedPlaceholder(_privateByPeer, bucket, pending.key);
  }

  void _removeGroupPlaceholder(_PendingGroup pending) {
    _removeFailedPlaceholder(_groupByGroup, pending.wire.groupId, pending.key);
  }

  void _removeFailedPlaceholder<T>(
    Map<String, List<_Entry<T>>> store,
    String bucket,
    String key,
  ) {
    final list = store[bucket];
    if (list == null) return;
    final index = list.indexWhere((entry) => entry.key == key);
    if (index == -1) return;
    final value = list[index].value;
    final failed = switch (value) {
      DecryptedMessage message => message.decryptionFailed,
      DecryptedGroupMessage message => message.decryptionFailed,
      _ => false,
    };
    if (!failed) return;
    list.removeAt(index);
    _notify();
  }

  // ── E2EE avatars (item 10.1) ───────────────────────────────────────────

  /// Sets our own avatar: pipeline → encrypt → upload → local mapping →
  /// announce to every established peer and group. Fail-closed: a failure
  /// at any step surfaces an error and leaves the previous avatar intact.
  Future<bool> setAvatar(Uint8List bytes) async {
    final me = _me;
    if (me == null) return false;
    final prepared = await prepareAvatar(bytes);
    if (prepared == null) {
      _showError('Could not process that image. Please use a JPG or PNG.');
      return false;
    }
    final sealed = encryptAvatar(prepared);
    final client = _mediaClient;
    final token = _mediaToken;
    if (client == null || token == null) {
      _showError('Not connected. Please try again.');
      return false;
    }
    final fileId = generateMediaId();
    try {
      final uploaded = await client.uploadAvatar(
        fileId: fileId,
        ciphertext: sealed.ciphertext,
        token: token,
      );
      if (!uploaded) {
        _showError('Avatar upload failed. Please try again.');
        return false;
      }
    } on MediaUploadException catch (error) {
      _showError(error.message);
      return false;
    }
    final entry = AvatarEntry(
      f: fileId,
      k: sealed.key,
      i: sealed.iv,
      s: sealed.sha256,
      ts: DateTime.now().millisecondsSinceEpoch,
    );
    _avatars.put(me.username, entry);
    _notify();
    _announceAvatar(entry);
    return true;
  }

  /// Removes our avatar: local clear plus a clear envelope so peers drop
  /// their mapping too (spec wire step 1, empty `f`).
  Future<bool> removeAvatar() async {
    final me = _me;
    if (me == null) return false;
    final entry = AvatarEntry(
      f: '',
      k: '',
      i: '',
      s: '',
      ts: DateTime.now().millisecondsSinceEpoch,
    );
    _avatars.put(me.username, entry);
    _notify();
    _announceAvatar(entry);
    return true;
  }

  @override
  Future<Uint8List?> avatarImage(String username) async {
    final entry = _avatars.get(username);
    if (entry == null || entry.isClear) return null;
    final cached = _avatars.image(entry.f);
    if (cached != null) return cached;
    final inflight = _avatars.inFlight(entry.f);
    if (inflight != null) return inflight;
    final client = _mediaClient;
    final token = _mediaToken;
    if (client == null || token == null) return null;
    if (!_avatars.shouldAttempt(
      entry.f,
      DateTime.now().millisecondsSinceEpoch,
    )) {
      return null;
    }
    final future = _fetchAvatar(entry, client, token);
    _avatars.setInFlight(entry.f, future);
    return future;
  }

  Future<Uint8List?> _fetchAvatar(
    AvatarEntry entry,
    MediaClient client,
    String token,
  ) async {
    try {
      final fetched = await client.downloadAvatar(
        fileId: entry.f,
        token: token,
      );
      if (fetched.status == 'expired') {
        // 404 after the 30-day TTL: the blob is gone for good.
        _avatars.markFailed(entry.f);
        return null;
      }
      if (fetched.status != 'ready') return null;
      final bytes = fetched.bytes;
      if (bytes == null) return null;
      // `s` is the sha256 of the ciphertext: a mismatch means a corrupt
      // or substituted blob — fail closed, never render it.
      if (sha256Base64(bytes) != entry.s) {
        _avatars.markFailed(entry.f);
        return null;
      }
      final plain = decryptBytes(
        bytes,
        base64Decode(entry.k),
        base64Decode(entry.i),
      );
      _avatars.putImage(entry.f, plain);
      return plain;
    } catch (_) {
      // Wrong key or corrupt entry: permanent for this fileId (the
      // letter stays without hammering the server).
      _avatars.markFailed(entry.f);
      return null;
    } finally {
      _avatars.clearInFlight(entry.f);
    }
  }

  /// Wire step: push [entry] (or our current mapping) to every
  /// established DM peer and every group. Best-effort — peers without a
  /// shared key are skipped silently and pick the avatar up on the next
  /// key-ready announce.
  void _announceAvatar(AvatarEntry entry) {
    final me = _me;
    if (me == null) return;
    for (final username in _knownUsernames()) {
      if (username == me.username) continue;
      unawaited(_announceAvatarToPeer(username, entry: entry));
    }
    for (final group in List<GroupInfo>.of(_groups)) {
      unawaited(_announceAvatarToGroup(group, entry: entry));
    }
  }

  /// Single-peer push; also fired from key-ready with the current mapping.
  Future<void> _announceAvatarToPeer(
    String username, {
    AvatarEntry? entry,
  }) async {
    final me = _me;
    if (me == null || username == me.username) return;
    final target = entry ?? _avatars.get(me.username);
    if (target == null || !_e2ee.hasSharedKey(username)) return;
    try {
      final payload = await _e2ee.encrypt(
        username,
        wrapAvatarEnvelope(target),
      );
      _enqueueOp(_noopOp);
      _socket.sendMessageSend(
        EncryptedMessagePayload(
          id: generateUuidV4(),
          to: username,
          ciphertext: payload.ciphertext,
          iv: payload.iv,
        ),
      );
    } catch (_) {
      // Best-effort: the next key-ready / set / membership change retries.
    }
  }

  /// Group fan-out: one ciphertext per member we share a key with,
  /// skipped entirely when nobody qualifies.
  Future<void> _announceAvatarToGroup(
    GroupInfo group, {
    AvatarEntry? entry,
  }) async {
    final me = _me;
    if (me == null) return;
    final target = entry ?? _avatars.get(me.username);
    if (target == null) return;
    try {
      await _e2ee.ensureSelfKey(me.username);
      final plaintext = wrapAvatarEnvelope(target);
      final ciphertexts = <GroupCiphertext>[];
      for (final member in group.members) {
        if (!_e2ee.hasSharedKey(member.username)) continue;
        try {
          final payload = await _e2ee.encrypt(member.username, plaintext);
          ciphertexts.add(
            GroupCiphertext(
              to: member.username,
              ciphertext: payload.ciphertext,
              iv: payload.iv,
            ),
          );
        } catch (_) {
          // Skip this member; the next announce retries for them.
        }
      }
      if (ciphertexts.isEmpty) return;
      _enqueueOp(_noopOp);
      _socket.sendGroupMessage(
        GroupEncryptedPayload(
          id: generateUuidV4(),
          groupId: group.groupId,
          ciphertexts: ciphertexts,
        ),
      );
    } catch (_) {
      // Best-effort, as the peer push.
    }
  }

  /// The mention-relevant body of a decrypted payload: null for media,
  /// polls and failed decryption (none can mention anyone).
  String? _mentionBodyOf(String plaintext, {required bool decryptionFailed}) {
    if (decryptionFailed) return null;
    final parsed = parseEnvelope(plaintext);
    if (parsed.isMedia || parsed.isPoll) return null;
    return parsed.isText ? parsed.text : plaintext;
  }

  static DecryptedMessage _privateMessage({
    required PrivateMessage wire,
    required bool isOwn,
    required String plaintext,
    required bool decryptionFailed,
  }) {
    final unwrapped = _unwrapPlaintext(plaintext, decryptionFailed);
    return DecryptedMessage(
      id: wire.id,
      from: wire.from,
      fromUsername: wire.fromUsername,
      to: wire.to,
      toUsername: wire.toUsername,
      plaintext: plaintext,
      body: unwrapped.body,
      reply: unwrapped.reply,
      edited: false,
      deleted: false,
      timestamp: wire.timestamp,
      isOwn: isOwn,
      decryptionFailed: decryptionFailed,
      media: unwrapped.media,
      mediaCap: unwrapped.mediaCap,
      mediaAlbum: unwrapped.mediaAlbum,
      poll: unwrapped.poll,
      expiresAt: unwrapped.expiresAt,
      burnSeconds: unwrapped.burnSeconds,
      isSystem: unwrapped.isSystem,
    );
  }

  /// Envelope-unwrapped view of a decrypted payload (spec C3): a media
  /// descriptor, a poll definition, a text body plus optional reply ref,
  /// or the raw string itself for legacy / unknown envelopes.
  static ({
    String? body,
    Map<String, dynamic>? reply,
    MediaDescriptor? media,
    String? mediaCap,
    List<MediaDescriptor>? mediaAlbum,
    PollDefinition? poll,
    int? expiresAt,
    int? burnSeconds,
    bool isSystem,
  })
  _unwrapPlaintext(String plaintext, bool decryptionFailed) {
    if (decryptionFailed) {
      return (
        body: null,
        reply: null,
        media: null,
        mediaCap: null,
        mediaAlbum: null,
        poll: null,
        expiresAt: null,
        burnSeconds: null,
        isSystem: false,
      );
    }
    final parsed = parseEnvelope(plaintext);
    if (parsed.isMedia) {
      return (
        body: null,
        reply: null,
        media: parsed.media,
        mediaCap: parsed.mediaCap,
        mediaAlbum: parsed.mediaAlbum,
        poll: null,
        expiresAt: parsed.expiresAt,
        burnSeconds: null,
        isSystem: false,
      );
    }
    if (parsed.isPoll) {
      return (
        body: null,
        reply: parsed.reply,
        media: null,
        mediaCap: null,
        mediaAlbum: null,
        poll: parsed.poll,
        expiresAt: parsed.expiresAt,
        burnSeconds: null,
        isSystem: false,
      );
    }
    if (parsed.isText) {
      return (
        body: parsed.text,
        reply: parsed.reply,
        media: null,
        mediaCap: null,
        mediaAlbum: null,
        poll: null,
        expiresAt: parsed.expiresAt,
        burnSeconds: parsed.burnSeconds,
        isSystem: false,
      );
    }
    if (parsed.isSystem) {
      return (
        body: parsed.systemText,
        reply: null,
        media: null,
        mediaCap: null,
        mediaAlbum: null,
        poll: null,
        expiresAt: parsed.expiresAt,
        burnSeconds: null,
        isSystem: true,
      );
    }
    return (
      body: plaintext,
      reply: null,
      media: null,
      mediaCap: null,
      mediaAlbum: null,
      poll: null,
      expiresAt: parsed.expiresAt,
      burnSeconds: null,
      isSystem: false,
    );
  }

  // ── Group message handling ─────────────────────────────────────────────

  void _handleGroupMessage(GroupMessage message) {
    final me = _me;
    if (me == null) return;
    // Item 12.4: drop inbound group messages from blocked senders.
    final isOwnEarly = message.from == me.userId;
    if (!isOwnEarly && _blocked.contains(message.fromUsername)) return;

    GroupCiphertext? myEntry;
    for (final entry in message.ciphertexts) {
      if (entry.to == me.username) {
        myEntry = entry;
        break;
      }
    }

    final key = message.dedupeKey;
    final isOwn = message.from == me.userId;
    if (myEntry == null) {
      // No ciphertext addressed to us; show a placeholder like the web
      // client (there is nothing to decrypt later).
      final built = _groupMessage(
        wire: message,
        isOwn: isOwn,
        plaintext: '[Encrypted]',
        decryptionFailed: true,
      );
      if (purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
        _upsert(_groupByGroup, message.groupId, key, built);
        _noteIncomingGroup(message, isOwn: isOwn);
      }
      return;
    }

    final pending = _PendingGroup(
      key: key,
      wire: message,
      myEntry: myEntry,
      decryptWith: message.fromUsername,
      isOwn: isOwn,
    );
    _pendingGroup[pending.key] = pending;

    if (_e2ee.hasSharedKey(pending.decryptWith)) {
      unawaited(_resolveGroup(pending));
      return;
    }
    // No key in memory yet: placeholder now, re-check after the persisted
    // peer keys load (see _resolveAfterLoad for the DM path).
    final built = _groupMessage(
      wire: message,
      isOwn: isOwn,
      plaintext: '[Encrypted]',
      decryptionFailed: true,
    );
    if (purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
      _upsert(_groupByGroup, message.groupId, pending.key, built);
      _noteIncomingGroup(message, isOwn: isOwn);
      unawaited(_resolveGroupAfterLoad(pending));
    } else {
      _pendingGroup.remove(pending.key);
    }
  }

  /// Re-checks a deferred group ciphertext after the persisted peer keys
  /// load; leaves it pending for the live key exchange when still locked.
  Future<void> _resolveGroupAfterLoad(_PendingGroup pending) async {
    await _e2ee.ensureLoaded();
    if (_disposed) return;
    if (!_pendingGroup.containsKey(pending.key)) return;
    if (!_e2ee.hasSharedKey(pending.decryptWith)) return;
    await _resolveGroup(pending);
  }

  Future<void> _resolveGroup(_PendingGroup pending) async {
    if (_disposed) return;
    if (!_e2ee.hasSharedKey(pending.decryptWith)) return;
    try {
      final plaintext = await _e2ee.decrypt(
        pending.decryptWith,
        pending.myEntry.ciphertext,
        pending.myEntry.iv,
      );
      if (_disposed) return;
      // Same divert as the DM path (item 10.1): group history replays
      // funnel through here too, so old avatar envelopes never render.
      if (_ingestAvatar(plaintext, pending.wire.fromUsername)) {
        _pendingGroup.remove(pending.key);
        _removeGroupPlaceholder(pending);
        return;
      }
      final built = _groupMessage(
        wire: pending.wire,
        isOwn: pending.isOwn,
        plaintext: plaintext,
        decryptionFailed: false,
      );
      if (!purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
        _pendingGroup.remove(pending.key);
        return;
      }
      _pendingGroup.remove(pending.key);
      _upsert(_groupByGroup, pending.wire.groupId, pending.key, built);
      // The decrypted body may reveal a mention the wire note couldn't see.
      _noteIncomingGroup(
        pending.wire,
        body: _mentionBodyOf(plaintext, decryptionFailed: false),
        decryptionFailed: false,
        isOwn: pending.isOwn,
      );
    } catch (error) {
      if (_disposed) return;
      if (error is StateError) return;
      final built = _groupMessage(
        wire: pending.wire,
        isOwn: pending.isOwn,
        plaintext: '[Decryption failed]',
        decryptionFailed: true,
      );
      if (!purge.shouldStoreAtIngestion(built.expiresAt, DateTime.now().millisecondsSinceEpoch)) {
        _pendingGroup.remove(pending.key);
        return;
      }
      // Keep the pending entry: a hybrid key derived later in this session
      // may still open the message — the placeholder flips on success.
      _upsert(_groupByGroup, pending.wire.groupId, pending.key, built);
      _noteIncomingGroup(pending.wire, decryptionFailed: true, isOwn: pending.isOwn);
    }
  }

  static DecryptedGroupMessage _groupMessage({
    required GroupMessage wire,
    required bool isOwn,
    required String plaintext,
    required bool decryptionFailed,
  }) {
    final unwrapped = _unwrapPlaintext(plaintext, decryptionFailed);
    return DecryptedGroupMessage(
      id: wire.id,
      groupId: wire.groupId,
      from: wire.from,
      fromUsername: wire.fromUsername,
      plaintext: plaintext,
      body: unwrapped.body,
      reply: unwrapped.reply,
      edited: false,
      deleted: false,
      timestamp: wire.timestamp,
      isOwn: isOwn,
      decryptionFailed: decryptionFailed,
      media: unwrapped.media,
      mediaCap: unwrapped.mediaCap,
      mediaAlbum: unwrapped.mediaAlbum,
      poll: unwrapped.poll,
      expiresAt: unwrapped.expiresAt,
      isSystem: unwrapped.isSystem,
    );
  }

  /// E2EE session callback: a peer's shared or hybrid key just became
  /// usable, so ciphertexts that arrived before any key existed (flushed
  /// offline messages) retry now.
  void _handleE2eeKeyReady(String peerUsername) {
    _retryPendingDecryptions();
    // Freshly established session: push our current avatar (item 10.1).
    _announceAvatarToPeer(peerUsername);
  }

  /// Re-runs decryption for every message still waiting on a shared key.
  void _retryPendingDecryptions() {
    if (_disposed) return;
    for (final pending in List<_PendingPrivate>.of(_pendingPrivate.values)) {
      unawaited(_resolvePrivate(pending));
    }
    for (final pending in List<_PendingGroup>.of(_pendingGroup.values)) {
      unawaited(_resolveGroup(pending));
    }
  }

  // ── Error handlers ─────────────────────────────────────────────────────

  void _handleDeliveryFailed(DeliveryFailedPayload payload) {
    _showError('Message to ${payload.to} failed: ${friendlyReason(payload.reason)}');
  }

  void _handleMessageRejected(MessageRejectedPayload payload) {
    _showError(friendlyErrorText(payload.reason));
    // The rejection carries no correlation id: undo the newest fresh op.
    _runLatestPendingOp();
  }

  void _handleErrorEvent(ErrorPayload payload) {
    _showError(friendlyErrorText(payload.message));
    // A rejected join (membership, topology, rate limit, SFU not
    // configured) only surfaces as this generic error — abort the
    // pending join rather than sticking in `joining`.
    if (_groupCallState == GroupCallState.joining) {
      leaveGroupCall();
    }
    // Pairing flows also fail through this channel (invalid code, device
    // cap, rate limit): surface it in the devices sheet instead of
    // polling until the pairing TTL expires.
    _devices.handleError(payload.message);
  }

  void _handleGroupError(GroupErrorPayload payload) {
    _showError(friendlyErrorText(payload.message));
  }

  // ── Internals ──────────────────────────────────────────────────────────

  void _upsert<T>(
    Map<String, List<_Entry<T>>> store,
    String bucket,
    String key,
    T value,
  ) {
    final list = store.putIfAbsent(bucket, () => <_Entry<T>>[]);
    final entry = _Entry<T>(key, value);
    final index = list.indexWhere((existing) => existing.key == key);
    if (index == -1) {
      list.add(entry);
    } else {
      list[index] = entry;
    }
    _notify();
  }

  Future<void> _ignoreErrors(Future<void> future) => future.catchError((Object _) {});

  void _notify() {
    if (_disposed) return;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    unawaited(_cleanupCall());
    _tokenRefreshSub?.cancel();
    _tokenRefreshSub = null;
    _devices.dispose();
    _errorTimer?.cancel();
    _errorTimer = null;
    _purgeTimer?.cancel();
    _purgeTimer = null;
    _typingRepeatTimer?.cancel();
    _typingRepeatTimer = null;
    // Item 13: a call may still be live when the controller is disposed.
    _stopSpeakerPolling();
    _sfuKeyTimer?.cancel();
    _sfuKeyTimer = null;
    for (final timer in _typingHideTimers.values) {
      timer.cancel();
    }
    _typingHideTimers.clear();
    // Item 15.1: a pending burn must never redact after teardown.
    for (final entry in _burnTimers.values) {
      entry.timer.cancel();
    }
    _burnTimers.clear();
    for (final unsubscribe in _subscriptions) {
      unsubscribe();
    }
    _subscriptions.clear();
    _socket.disconnect();
    super.dispose();
  }
}
