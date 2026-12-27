// ── Item 14: linked-device credential (secondary role) ─────────────────────
//
// After a pairing completes, the phone keeps the minimum needed to come
// back as the same linked device on later launches: the deterministic
// deviceId, the account username, the primary-signed certificate and THIS
// device's ECDSA login-proof scalar. No password, no reusable server
// secret — `device:login` proves possession of the private key instead.
// Mirrors localStorage `sk.linkedDevice` in the web client.

import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

class LinkedDeviceRecord {
  const LinkedDeviceRecord({
    required this.deviceId,
    required this.username,
    required this.cert,
    required this.sigPrivHex,
  });

  factory LinkedDeviceRecord.fromJson(Map<String, dynamic> json) {
    final deviceId = json['deviceId'];
    final username = json['username'];
    final cert = json['cert'];
    final sigPrivHex = json['sigPrivHex'];
    if (deviceId is! String ||
        deviceId.isEmpty ||
        username is! String ||
        cert is! String ||
        sigPrivHex is! String) {
      throw const FormatException('incomplete linked-device record');
    }
    return LinkedDeviceRecord(
      deviceId: deviceId,
      username: username,
      cert: cert,
      sigPrivHex: sigPrivHex,
    );
  }

  final String deviceId;
  final String username;
  final String cert;

  /// Hex ECDSA P-256 private scalar for `device:login` signatures.
  final String sigPrivHex;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'deviceId': deviceId,
    'username': username,
    'cert': cert,
    'sigPrivHex': sigPrivHex,
  };
}

abstract final class LinkedDeviceStore {
  static const String prefsKey = 'sk.linkedDevice';

  /// Returns the stored record, or null when absent/corrupt.
  static Future<LinkedDeviceRecord?> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(prefsKey);
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      return LinkedDeviceRecord.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  static Future<void> save(LinkedDeviceRecord record) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(prefsKey, jsonEncode(record.toJson()));
    } catch (_) {
      // Best-effort persistence (no plugin in unit tests, storage full…).
    }
  }

  static Future<void> clear() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(prefsKey);
    } catch (_) {
      // Best-effort persistence.
    }
  }
}
