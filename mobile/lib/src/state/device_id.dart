// ── Item 14: stable per-install device identity ────────────────────────────
//
// The web client keeps its id in localStorage (`sk.deviceId`); mobile keeps
// the same shape in SharedPreferences: `dev_` + unpadded base64url of 32
// random bytes. It is attached to every auth payload so the server upserts
// this phone as a self row (multi-session inventory + push routing).

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:shared_preferences/shared_preferences.dart';

abstract final class DeviceIdentity {
  static const String prefsKey = 'sk.deviceId';
  static final Random _random = Random.secure();

  static String? _cached;
  static Future<void>? _preload;

  /// Display name used for this device's rows and pairing requests.
  static const String deviceName = 'Mobile app';

  /// Loads the persisted id (or generates and persists the first one).
  /// Called once from `main()` and defensively from `ChatController` so a
  /// first auth never races the preference read in practice.
  static Future<void> preload() => _preload ??= _resolve();

  static Future<void> _resolve() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final stored = prefs.getString(prefsKey);
      if (stored != null && stored.isNotEmpty) {
        _cached = stored;
        return;
      }
      final generated = _cached ?? _generate();
      _cached = generated;
      await prefs.setString(prefsKey, generated);
    } catch (_) {
      // No plugin in unit tests / storage failure: an in-memory id keeps
      // this session consistent (it just will not survive a restart).
      _cached ??= _generate();
    }
  }

  /// Synchronous id for auth payloads. Returns the cached value, falling
  /// back to a fresh in-memory id while [preload] is still in flight.
  static String getDeviceId() {
    final hit = _cached;
    if (hit != null) return hit;
    final generated = _generate();
    _cached = generated;
    return generated;
  }

  static String _generate() {
    final bytes = Uint8List(32);
    for (var i = 0; i < bytes.length; i++) {
      bytes[i] = _random.nextInt(256);
    }
    final encoded = base64UrlEncode(bytes).replaceAll('=', '');
    return 'dev_$encoded';
  }
}
