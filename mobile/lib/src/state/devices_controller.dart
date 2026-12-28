// ── Item 14: device pairing + push controller (mobile) ─────────────────────
//
// Framework-free state machine behind the Settings → Devices & push sheet.
// Dart port of `frontend/src/lib/devices.ts`: the socket service (injectable
// — tests use the fake) carries every wire call, server events reach it
// through the typed `onDevice*` listeners registered in the constructor.
//
// Primary role: startLink → created (code/QR) → request → approve (signed
// cert + sealed key sync) / deny.
// Secondary role: enterCode → accepted → status polling → approved → open
// key sync, adopt the identity, persist the linked record, device:login.

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../crypto/device_crypto.dart';
import '../crypto/e2ee.dart';
import '../models/models.dart';
import '../net/socket_service.dart';
import 'device_id.dart';
import 'linked_device.dart';

/// Progress of the secondary role ("enter pairing code").
class DeviceLinkingView {
  const DeviceLinkingView({required this.phase, this.message});

  /// `'waiting' | 'linked' | 'denied' | 'expired' | 'error'`.
  final String phase;
  final String? message;
}

/// An open pairing session on the primary side.
class DevicePairingView {
  const DevicePairingView({
    required this.pairingId,
    required this.code,
    required this.expiresAt,
    this.deviceName,
  });

  final String pairingId;
  final String code;
  final int expiresAt;

  /// Name of the secondary once it accepted the code (null = still waiting).
  final String? deviceName;
}

@immutable
class DevicesViewState {
  const DevicesViewState({
    this.devices = const <DeviceDto>[],
    this.pairing,
    this.linking,
    this.pushSupported = false,
  });

  final List<DeviceDto> devices;
  final DevicePairingView? pairing;
  final DeviceLinkingView? linking;

  /// Whether the active [PushBridge] can deliver pushes (play flavor).
  final bool pushSupported;

  DevicesViewState copyWith({
    List<DeviceDto>? devices,
    DevicePairingView? pairing,
    DeviceLinkingView? linking,
    bool? pushSupported,
    bool clearPairing = false,
    bool clearLinking = false,
  }) {
    return DevicesViewState(
      devices: devices ?? this.devices,
      pairing: clearPairing ? null : (pairing ?? this.pairing),
      linking: clearLinking ? null : (linking ?? this.linking),
      pushSupported: pushSupported ?? this.pushSupported,
    );
  }
}

/// User-facing text for every `device:login_error` reason (spec: the
/// revoked/expired family collapses to one honest sentence). Named to avoid
/// colliding with the `deviceLoginMessage` signing string in device_crypto.
String deviceLoginErrorText(String reason) {
  switch (reason) {
    case 'revoked':
    case 'expired':
    case 'unknown_device':
      return 'This device was revoked or has expired. Link it again.';
    case 'bad_signature':
    case 'validation_failed':
      return 'This device could not be verified. Link it again.';
    case 'stale_timestamp':
      return 'Device clock is off. Check the system time and try again.';
    case 'rate_limited':
      return 'Too many attempts. Please wait a moment and try again.';
    default:
      return 'This device could not be verified. Link it again.';
  }
}

class _PairingSession {
  _PairingSession({required this.pairingId, required this.signKey});

  final String pairingId;
  final DeviceSigningKey signKey;
  DevicePairRequestPayload? request;
}

class _PendingLink {
  _PendingLink({
    required this.encKeyPair,
    required this.signKey,
    required this.encPub,
    required this.sigPub,
    required this.deviceId,
    required this.name,
  });

  final E2eeKeyPair encKeyPair;
  final DeviceSigningKey signKey;
  final String encPub;
  final String sigPub;
  final String deviceId;
  final String name;
}

class _LinkSession {
  _LinkSession({required this.pairingId, required this.pending});

  final String pairingId;
  final _PendingLink pending;
  bool imported = false;
}

class DevicesController extends ChangeNotifier {
  DevicesController({
    required SocketService socket,
    required Future<String> Function() exportKeySync,
    required Future<void> Function(Map<String, dynamic> state) importKeySync,
    required String? Function() getUserId,
    int Function()? now,
    void Function(String reason)? onLoginError,
    void Function(String message)? onNotice,
  }) : _socket = socket,
       _now = now ?? (() => DateTime.now().millisecondsSinceEpoch) {
    _exportKeySync = exportKeySync;
    _importKeySync = importKeySync;
    _getUserId = getUserId;
    _onLoginError = onLoginError;
    _onNotice = onNotice;
    _subscriptions = <Unsubscribe>[
      socket.onDeviceListResult(_handleList),
      socket.onDevicePairCreated(_handleCreated),
      socket.onDevicePairRequest(_handleRequest),
      socket.onDevicePairApproved((_) => _finishPairing()),
      socket.onDevicePairDenied((_) => _finishPairing()),
      socket.onDevicePairAccepted(_handleAccepted),
      socket.onDevicePairStatusResult((payload) {
        unawaited(_handleStatus(payload));
      }),
      socket.onDeviceLoginSuccess(handleLoginSuccess),
      socket.onDeviceLoginError(_handleLoginError),
      socket.onDeviceRevoked(_handleRevoked),
      socket.onPushResult(_handlePushResult),
    ];
    // A linked install's rows are keyed by the stored cert-derived id; read
    // it once at construction so pushEnabled / "This device" are correct
    // from the first device:list after a boot-time linked login.
    unawaited(
      LinkedDeviceStore.load().then((record) {
        if (record != null && _activeDeviceId == null) {
          _activeDeviceId = record.deviceId;
          _update(_view);
        }
      }),
    );
  }

  final SocketService _socket;
  late final Future<String> Function() _exportKeySync;
  late final Future<void> Function(Map<String, dynamic> state) _importKeySync;
  late final String? Function() _getUserId;
  final int Function() _now;
  late final void Function(String reason)? _onLoginError;
  late final void Function(String message)? _onNotice;
  late final List<Unsubscribe> _subscriptions;

  DevicesViewState _view = const DevicesViewState();
  _PairingSession? _pairing;
  _PendingLink? _pendingLink;
  _LinkSession? _link;

  DevicesViewState get view => _view;

  // The id this install currently authenticates as: the linked record's
  // deviceId when running as a linked device, else the local install id.
  // A linked install's rows are keyed by the cert-derived id, so reading
  // DeviceIdentity here would always miss (push toggle + "This device").
  String? _activeDeviceId;

  /// The id of the device row that belongs to THIS install.
  String get selfDeviceId => _activeDeviceId ?? DeviceIdentity.getDeviceId();

  bool get pushSupported => _view.pushSupported;

  /// Push opt-in for THIS device, read from our own row (default off).
  bool get pushEnabled {
    final self = selfDeviceId;
    for (final device in _view.devices) {
      if (device.deviceId == self) return device.pushEnabled;
    }
    return false;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  @override
  void dispose() {
    for (final unsubscribe in _subscriptions) {
      unsubscribe();
    }
    super.dispose();
  }

  void _update(DevicesViewState next) {
    _view = next;
    notifyListeners();
  }

  // ── device registry ────────────────────────────────────────────────────

  void refresh() {
    _socket.sendDeviceList();
  }

  void revoke(String deviceId) {
    _socket.sendDeviceRevoke(DeviceRevokePayload(deviceId: deviceId));
  }

  void _handleList(DeviceListResultPayload payload) {
    _update(_view.copyWith(devices: payload.devices));
  }

  void _handleRevoked(DeviceRevokePayload payload) {
    // Drop our own linked credential when the revoked row is this install.
    unawaited(
      LinkedDeviceStore.load().then((record) {
        if (record != null && record.deviceId == payload.deviceId) {
          LinkedDeviceStore.clear();
        }
      }),
    );
    _update(
      _view.copyWith(
        devices: [
          for (final device in _view.devices)
            if (device.deviceId == payload.deviceId)
              DeviceDto(
                deviceId: device.deviceId,
                name: device.name,
                kind: device.kind,
                createdAt: device.createdAt,
                lastSeenAt: device.lastSeenAt,
                expiresAt: device.expiresAt,
                revoked: true,
                pushEnabled: false,
                tokenSet: device.tokenSet,
                connected: false,
              )
            else
              device,
        ],
      ),
    );
  }

  // ── primary role: link another device ──────────────────────────────────

  Future<void> startLink(String name) async {
    final signKey = generateDeviceSigningKey();
    // Keep the key until `device:pair:created` binds it to a session.
    _createdKey = signKey;
    _socket.sendDevicePairCreate(
      DevicePairCreatePayload(name: name, signPub: signKey.publicKeyB64),
    );
  }

  DeviceSigningKey? _createdKey;

  void _handleCreated(DevicePairCreatedPayload payload) {
    final signKey = _createdKey;
    if (signKey == null) return;
    _createdKey = null;
    _pairing = _PairingSession(pairingId: payload.pairingId, signKey: signKey);
    _update(
      _view.copyWith(
        pairing: DevicePairingView(
          pairingId: payload.pairingId,
          code: payload.code,
          expiresAt: payload.expiresAt,
        ),
      ),
    );
  }

  void _handleRequest(DevicePairRequestPayload payload) {
    final pairing = _pairing;
    if (pairing == null || pairing.pairingId != payload.pairingId) return;
    pairing.request = payload;
    final current = _view.pairing;
    if (current != null) {
      _update(_view.copyWith(pairing: DevicePairingView(
        pairingId: current.pairingId,
        code: current.code,
        expiresAt: current.expiresAt,
        deviceName: payload.name,
      )));
    }
  }

  /// Signs the certificate with the per-pairing key and seals the key-sync
  /// export to the secondary's encPub — all three ride one approve event.
  Future<void> approve() async {
    final pairing = _pairing;
    final request = pairing?.request;
    if (pairing == null || request == null) return;
    final userId = _getUserId();
    if (userId == null) return;
    final iat = _now();
    final deviceId = await linkedDeviceId(request.encPub);
    final cert = jsonEncode(<String, dynamic>{
      'v': 1,
      'userId': userId,
      'deviceId': deviceId,
      'name': request.name,
      'encPub': request.encPub,
      'sigPub': request.sigPub,
      'iat': iat,
      'exp': iat + _certLifetimeMs,
    });
    final sig = signDeviceMessage(pairing.signKey, cert);
    final plaintext = await _exportKeySync();
    final blob = await sealKeySync(plaintext, request.encPub);
    _socket.sendDevicePairApprove(
      DevicePairApprovePayload(
        pairingId: pairing.pairingId,
        cert: cert,
        sig: sig,
        ciphertext: blob['ciphertext']!,
        iv: blob['iv']!,
      ),
    );
  }

  void deny() {
    final pairing = _pairing;
    if (pairing == null) return;
    _socket.sendDevicePairDeny(PairingIdPayload(pairingId: pairing.pairingId));
  }

  void cancelPairing() {
    deny();
    _finishPairing();
  }

  void _finishPairing() {
    _pairing = null;
    _createdKey = null;
    if (_view.pairing != null) {
      _update(_view.copyWith(clearPairing: true));
    }
  }

  // ── secondary role: enter a pairing code ───────────────────────────────

  Future<void> enterCode(String code, String name) async {
    final trimmed = code.trim();
    if (trimmed.isEmpty) return;
    final encKeyPair = await generateKeyPair();
    final encPub = await exportPublicKey(encKeyPair.publicKey);
    final signKey = generateDeviceSigningKey();
    final deviceId = await linkedDeviceId(encPub);
    _pendingLink = _PendingLink(
      encKeyPair: encKeyPair,
      signKey: signKey,
      encPub: encPub,
      sigPub: signKey.publicKeyB64,
      deviceId: deviceId,
      name: name,
    );
    _socket.sendDevicePairAccept(
      DevicePairAcceptPayload(
        code: trimmed,
        name: name,
        encPub: encPub,
        sigPub: signKey.publicKeyB64,
      ),
    );
  }

  void _handleAccepted(DevicePairAcceptedPayload payload) {
    final pending = _pendingLink;
    if (pending == null) return;
    _pendingLink = null;
    _link = _LinkSession(pairingId: payload.pairingId, pending: pending);
    _update(_view.copyWith(linking: const DeviceLinkingView(phase: 'waiting')));
  }

  /// Called by the sheet's backoff timer while `phase == 'waiting'`.
  void pollStatus() {
    final link = _link;
    if (link == null || link.imported) return;
    _socket.sendDevicePairStatus(PairingIdPayload(pairingId: link.pairingId));
  }

  Future<void> _handleStatus(DevicePairStatusResultPayload payload) async {
    final link = _link;
    if (link == null) return;
    switch (payload.state) {
      case 'pending':
        return;
      case 'denied':
        _link = null;
        _update(_view.copyWith(linking: const DeviceLinkingView(phase: 'denied')));
        return;
      case 'expired':
        _link = null;
        _update(_view.copyWith(linking: const DeviceLinkingView(phase: 'expired')));
        return;
    }
    // approved — pull username + cert + sealed key sync exactly once.
    if (link.imported) return;
    final blob = payload.keyBlob;
    final username = payload.username;
    final cert = payload.cert;
    final deviceId = payload.deviceId;
    if (blob == null || username == null || cert == null || deviceId == null) {
      _link = null;
      _update(
        _view.copyWith(
          linking: const DeviceLinkingView(
            phase: 'error',
            message: 'Pairing finished without key material. Try again.',
          ),
        ),
      );
      return;
    }
    link.imported = true;
    try {
      final json = await openKeySync(blob.ciphertext, blob.iv, link.pending.encKeyPair);
      final state = jsonDecode(json);
      if (state is! Map<String, dynamic>) {
        throw const FormatException('key-sync payload is not an object');
      }
      await _importKeySync(state);
      await LinkedDeviceStore.save(
        LinkedDeviceRecord(
          deviceId: deviceId,
          username: username,
          cert: cert,
          sigPrivHex: exportDeviceSigningScalar(link.pending.signKey),
        ),
      );
      final ts = _now();
      final sig = signDeviceMessage(link.pending.signKey, deviceLoginMessage(deviceId, ts));
      _socket.sendDeviceLogin(
        DeviceLoginPayload(deviceId: deviceId, ts: ts, sig: sig),
      );
    } catch (_) {
      link.imported = false;
      _update(
        _view.copyWith(
          linking: const DeviceLinkingView(
            phase: 'error',
            message: 'Could not import the key material. Try pairing again.',
          ),
        ),
      );
    }
  }

  void handleLoginSuccess(DeviceLoginSuccessPayload payload) {
    final wasLinking = _link != null || _pendingLink != null;
    _link = null;
    _pendingLink = null;
    if (wasLinking) {
      _update(_view.copyWith(linking: const DeviceLinkingView(phase: 'linked')));
    }
    // A boot-time linked login has no pairing flow in flight, but the list
    // still needs fetching — refresh unconditionally so a linked install
    // starts with its rows instead of an empty sheet.
    refresh();
  }

  // A generic ERROR while a pairing flow is live (invalid code, device cap,
  // bad approval signature, rate limit): fail the flow loudly instead of
  // letting the secondary poll until the pairing TTL expires. No pairing in
  // flight → nothing to fail, the toast alone stands.
  void handleError(String message) {
    final wasPending = _pendingLink != null || _link != null;
    final wasPairing = _pairing != null;
    if (!wasPending && !wasPairing) return;
    _pendingLink = null;
    _link = null;
    _pairing = null;
    _update(
      _view.copyWith(
        clearPairing: true,
        linking: DeviceLinkingView(phase: 'error', message: message),
      ),
    );
  }

  void _handleLoginError(DeviceLoginErrorPayload payload) {
    if (payload.reason == 'revoked' ||
        payload.reason == 'expired' ||
        payload.reason == 'unknown_device') {
      unawaited(LinkedDeviceStore.clear());
    }
    final wasLinking = _link != null || _pendingLink != null;
    _link = null;
    _pendingLink = null;
    if (wasLinking) {
      _update(
        _view.copyWith(
          linking: DeviceLinkingView(
            phase: 'error',
            message: deviceLoginErrorText(payload.reason),
          ),
        ),
      );
    }
    _onLoginError?.call(payload.reason);
  }

  void cancelLink() {
    _link = null;
    _pendingLink = null;
    if (_view.linking != null) {
      _update(_view.copyWith(clearLinking: true));
    }
  }

  // ── push (play flavor only; the noop bridge never reaches capability) ──

  void setPushSupported(bool supported) {
    if (_view.pushSupported == supported) return;
    _update(_view.copyWith(pushSupported: supported));
  }

  /// Stores the FCM token on this device's row (identified socket only).
  void registerPushToken(String token) {
    _socket.sendPushRegister(
      PushRegisterPayload(token: token, platform: 'fcm'),
    );
  }

  void setPushEnabled(bool enabled) {
    _socket.sendPushSet(PushSetPayload(enabled: enabled));
  }

  void _handlePushResult(PushResultPayload payload) {
    if (!payload.ok) {
      _onNotice?.call(
        payload.error == 'device_required'
            ? 'Push is unavailable until this device signs in again.'
            : 'Could not update push notifications.',
      );
      return;
    }
    // The self row now carries the fresh flag/toggle state.
    refresh();
  }

  /// Same as the web client's 30-day certificate window.
  static const int _certLifetimeMs = 30 * 24 * 60 * 60 * 1000;
}
