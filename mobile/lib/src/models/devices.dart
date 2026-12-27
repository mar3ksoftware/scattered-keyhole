// ── Item 14: device registry, pairing and push payloads ───────────────────
//
// Dart port of the `Device*` / `Push*` types from `backend/src/types.ts`.
// The backend validates every payload with Zod `strictObject`s, so outbound
// classes omit optional fields entirely instead of sending null.

import 'json_utils.dart';

/// One row of `device:list:result` (own rows only; never carries a token).
class DeviceDto {
  const DeviceDto({
    required this.deviceId,
    required this.name,
    required this.kind,
    required this.createdAt,
    required this.lastSeenAt,
    required this.expiresAt,
    required this.revoked,
    required this.pushEnabled,
    required this.tokenSet,
    required this.connected,
  });

  factory DeviceDto.fromJson(Map<String, dynamic> json) {
    return DeviceDto(
      deviceId: readString(json['deviceId']),
      name: readString(json['name']),
      kind: readString(json['kind'], 'self') == 'linked' ? 'linked' : 'self',
      createdAt: readInt(json['createdAt']),
      lastSeenAt: readInt(json['lastSeenAt']),
      expiresAt: json['expiresAt'] == null ? null : readInt(json['expiresAt']),
      revoked: readBool(json['revoked']),
      pushEnabled: readBool(json['pushEnabled']),
      tokenSet: readBool(json['tokenSet']),
      connected: readBool(json['connected']),
    );
  }

  final String deviceId;
  final String name;

  /// `'self'` (this account's own logins) or `'linked'` (paired sub-device).
  final String kind;
  final int createdAt;
  final int lastSeenAt;
  final int? expiresAt;
  final bool revoked;
  final bool pushEnabled;
  final bool tokenSet;
  final bool connected;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'deviceId': deviceId,
    'name': name,
    'kind': kind,
    'createdAt': createdAt,
    'lastSeenAt': lastSeenAt,
    'expiresAt': expiresAt,
    'revoked': revoked,
    'pushEnabled': pushEnabled,
    'tokenSet': tokenSet,
    'connected': connected,
  };
}

/// Inbound `device:list:result`.
class DeviceListResultPayload {
  const DeviceListResultPayload({required this.devices});

  factory DeviceListResultPayload.fromJson(Map<String, dynamic> json) {
    return DeviceListResultPayload(
      devices: readList(json['devices'])
          .map((entry) => DeviceDto.fromJson(asJsonMap(entry)))
          .toList(growable: false),
    );
  }

  final List<DeviceDto> devices;
}

/// Outbound `device:revoke`; also the shape of inbound `device:revoked`.
class DeviceRevokePayload {
  const DeviceRevokePayload({required this.deviceId});

  factory DeviceRevokePayload.fromJson(Map<String, dynamic> json) =>
      DeviceRevokePayload(deviceId: readString(json['deviceId']));

  final String deviceId;

  Map<String, dynamic> toJson() => <String, dynamic>{'deviceId': deviceId};
}

/// Outbound `device:pair:create` — `signPub` is a fresh ECDSA P-256
/// pubkey (raw standard base64) used only to verify this pairing's approve.
class DevicePairCreatePayload {
  const DevicePairCreatePayload({required this.name, required this.signPub});

  final String name;
  final String signPub;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'name': name,
    'signPub': signPub,
  };
}

/// Inbound `device:pair:created`.
class DevicePairCreatedPayload {
  const DevicePairCreatedPayload({
    required this.pairingId,
    required this.code,
    required this.expiresAt,
  });

  factory DevicePairCreatedPayload.fromJson(Map<String, dynamic> json) =>
      DevicePairCreatedPayload(
        pairingId: readString(json['pairingId']),
        code: readString(json['code']),
        expiresAt: readInt(json['expiresAt']),
      );

  final String pairingId;
  final String code;
  final int expiresAt;
}

/// Outbound `device:pair:accept` — pre-login, IP rate-limited.
class DevicePairAcceptPayload {
  const DevicePairAcceptPayload({
    required this.code,
    required this.name,
    required this.encPub,
    required this.sigPub,
  });

  final String code;
  final String name;

  /// Fresh ECDH P-256 pubkey (raw standard base64): the key-sync channel
  /// the primary seals the E2EE export to.
  final String encPub;

  /// Fresh ECDSA P-256 pubkey (raw standard base64): this device's future
  /// `device:login` proof key.
  final String sigPub;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'code': code,
    'name': name,
    'encPub': encPub,
    'sigPub': sigPub,
  };
}

/// Inbound `device:pair:accepted` — echoes the acceptor's `pairingId`.
class DevicePairAcceptedPayload {
  const DevicePairAcceptedPayload({required this.pairingId});

  factory DevicePairAcceptedPayload.fromJson(Map<String, dynamic> json) =>
      DevicePairAcceptedPayload(pairingId: readString(json['pairingId']));

  final String pairingId;
}

/// Inbound `device:pair:request` — delivered to the approver's sockets.
class DevicePairRequestPayload {
  const DevicePairRequestPayload({
    required this.pairingId,
    required this.name,
    required this.encPub,
    required this.sigPub,
  });

  factory DevicePairRequestPayload.fromJson(Map<String, dynamic> json) =>
      DevicePairRequestPayload(
        pairingId: readString(json['pairingId']),
        name: readString(json['name']),
        encPub: readString(json['encPub']),
        sigPub: readString(json['sigPub']),
      );

  final String pairingId;
  final String name;
  final String encPub;
  final String sigPub;
}

/// Outbound `device:pair:approve` — cert + signature + sealed key-sync
/// blob ride one event. `sig` is ECDSA P-256 (raw r||s, base64url) over
/// the EXACT `cert` string.
class DevicePairApprovePayload {
  const DevicePairApprovePayload({
    required this.pairingId,
    required this.cert,
    required this.sig,
    required this.ciphertext,
    required this.iv,
  });

  final String pairingId;
  final String cert;
  final String sig;
  final String ciphertext;
  final String iv;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'pairingId': pairingId,
    'cert': cert,
    'sig': sig,
    'ciphertext': ciphertext,
    'iv': iv,
  };
}

/// Inbound `device:pair:approved` / `device:pair:denied` / outbound
/// `device:pair:deny` and `device:pair:status` — all `{pairingId}`.
class PairingIdPayload {
  const PairingIdPayload({required this.pairingId});

  factory PairingIdPayload.fromJson(Map<String, dynamic> json) =>
      PairingIdPayload(pairingId: readString(json['pairingId']));

  final String pairingId;

  Map<String, dynamic> toJson() => <String, dynamic>{'pairingId': pairingId};
}

/// Sealed key-sync blob returned by `device:pair:status:result`.
class KeySyncBlob {
  const KeySyncBlob({required this.ciphertext, required this.iv});

  factory KeySyncBlob.fromJson(Map<String, dynamic> json) => KeySyncBlob(
    ciphertext: readString(json['ciphertext']),
    iv: readString(json['iv']),
  );

  final String ciphertext;
  final String iv;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'ciphertext': ciphertext,
    'iv': iv,
  };
}

/// Inbound `device:pair:status:result` — the acceptor pulls the username,
/// certificate and key-sync blob here once the approver approved.
class DevicePairStatusResultPayload {
  const DevicePairStatusResultPayload({
    required this.state,
    this.username,
    this.deviceId,
    this.cert,
    this.keyBlob,
  });

  factory DevicePairStatusResultPayload.fromJson(Map<String, dynamic> json) {
    final blob = json['keyBlob'];
    return DevicePairStatusResultPayload(
      state: readString(json['state'], 'pending'),
      username: readNullableString(json['username']),
      deviceId: readNullableString(json['deviceId']),
      cert: readNullableString(json['cert']),
      keyBlob: blob == null ? null : KeySyncBlob.fromJson(asJsonMap(blob)),
    );
  }

  /// `'pending' | 'approved' | 'denied' | 'expired'`.
  final String state;
  final String? username;
  final String? deviceId;
  final String? cert;
  final KeySyncBlob? keyBlob;
}

/// Outbound `device:login` — ECDSA over
/// `sk-device-login:v1:${deviceId}:${ts}`, ts within ±120s.
class DeviceLoginPayload {
  const DeviceLoginPayload({
    required this.deviceId,
    required this.ts,
    required this.sig,
  });

  final String deviceId;
  final int ts;
  final String sig;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'deviceId': deviceId,
    'ts': ts,
    'sig': sig,
  };
}

/// Inbound `device:login_success`.
class DeviceLoginSuccessPayload {
  const DeviceLoginSuccessPayload({
    required this.userId,
    required this.username,
    required this.deviceId,
  });

  factory DeviceLoginSuccessPayload.fromJson(Map<String, dynamic> json) =>
      DeviceLoginSuccessPayload(
        userId: readString(json['userId']),
        username: readString(json['username']),
        deviceId: readString(json['deviceId']),
      );

  final String userId;
  final String username;
  final String deviceId;
}

/// Inbound `device:login_error` — `reason` is one of the Zod-bounded set
/// (`unknown_device|revoked|expired|bad_signature|stale_timestamp|
/// validation_failed|rate_limited`).
class DeviceLoginErrorPayload {
  const DeviceLoginErrorPayload({required this.reason});

  factory DeviceLoginErrorPayload.fromJson(Map<String, dynamic> json) =>
      DeviceLoginErrorPayload(reason: readString(json['reason']));

  final String reason;
}

/// Outbound `push:register` — the FCM token for this device row. Tokens
/// are never logged and never returned by `device:list`.
class PushRegisterPayload {
  const PushRegisterPayload({required this.token, required this.platform});

  final String token;

  /// `'fcm'` (APNs rides FCM on iOS).
  final String platform;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'token': token,
    'platform': platform,
  };
}

/// Outbound `push:set` — per-device opt-in toggle (default false).
class PushSetPayload {
  const PushSetPayload({required this.enabled});

  final bool enabled;

  Map<String, dynamic> toJson() => <String, dynamic>{'enabled': enabled};
}

/// Inbound `push:result`.
class PushResultPayload {
  const PushResultPayload({required this.ok, this.error});

  factory PushResultPayload.fromJson(Map<String, dynamic> json) =>
      PushResultPayload(
        ok: readBool(json['ok']),
        error: readNullableString(json['error']),
      );

  final bool ok;
  final String? error;
}
