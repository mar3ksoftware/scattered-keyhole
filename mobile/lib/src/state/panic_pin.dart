// ── Item 15.3: panic (duress) PIN + local wipe ──────────────────────────
//
// Fully local: the record is a salted PBKDF2-HMAC-SHA256 hash in
// SharedPreferences and the wipe only destroys this device's account
// state. No event is ever emitted — the server learns nothing, which is
// the whole point of a duress path. The hash cost mirrors QuickLoginStore
// (a 4-6 digit PIN is a small space; grinding must be expensive).

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:shared_preferences/shared_preferences.dart';

abstract final class PanicPinStore {
  static const String prefsKey = 'panic_pin_v1';
  static const int iterations = 100000;
  static final RegExp _pinPattern = RegExp(r'^\d{4,6}$');

  /// Account-scoped prefs keys the wipe destroys. Device settings
  /// (privacy mode, audio, server URL) and this record itself stay: they
  /// carry no account data, and keeping the record leaves the duress path
  /// armed on what now looks like a fresh install.
  static const Set<String> wipedKeys = <String>{
    'e2ee_identity_scalar',
    'quick_login_v1',
    'avatar_keys',
    'sk.blocked',
    'sk.deviceId',
    'sk.linkedDevice',
  };

  /// Every persisted peer record (public key, shared key, hybrid keys)
  /// lives under this prefix and goes with the wipe.
  static const String peerKeyPrefix = 'e2ee_peer_key_';

  /// True when a duress PIN is armed on this device.
  static Future<bool> hasPanicPin() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getString(prefsKey) != null;
    } catch (_) {
      // Platform channel missing (tests) — treat as disarmed.
      return false;
    }
  }

  /// Arms (or re-arms) the duress path. The PIN itself is never stored —
  /// only a per-arm random salt and its PBKDF2 hash.
  static Future<void> setPanicPin(String pin) async {
    if (!_pinPattern.hasMatch(pin)) {
      throw const FormatException('Panic PIN must be 4-6 digits');
    }
    final salt = _randomBytes(16);
    final hash = _hashPin(pin, salt);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      prefsKey,
      jsonEncode(<String, Object>{'v': 1, 's': base64Encode(salt), 'h': hash}),
    );
  }

  /// Removes the duress record (Settings → Privacy, "Remove").
  static Future<void> clear() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(prefsKey);
    } catch (_) {
      // Best-effort.
    }
  }

  /// Verifies [pin] against the armed record; false when disarmed, the
  /// input is not PIN-shaped, or the record is corrupt.
  static Future<bool> matches(String pin) async {
    if (!_pinPattern.hasMatch(pin)) return false;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(prefsKey);
      if (raw == null) return false;
      final map = jsonDecode(raw);
      if (map is! Map<String, dynamic>) return false;
      if (map['v'] != 1) return false;
      final saltB64 = map['s'];
      final hash = map['h'];
      if (saltB64 is! String ||
          saltB64.isEmpty ||
          hash is! String ||
          hash.isEmpty) {
        return false;
      }
      return _hashPin(pin, base64Decode(saltB64)) == hash;
    } catch (_) {
      // Corrupt record or missing storage — same outcome: no match.
      return false;
    }
  }

  /// The sign-in form's duress gate: a panic PIN typed with no password.
  /// The password stays required for a real sign-in, so a reused PIN can
  /// never trigger the wipe by accident.
  static Future<bool> isPanicUnlock(String password, String pin) async {
    if (password.isNotEmpty || pin.isEmpty) return false;
    return matches(pin);
  }

  /// Drops this device's account state: identity keypair, every peer key
  /// record, the remembered quick-login credentials, avatars, block list,
  /// device id and the linked-device credential. Best-effort: a locked-down
  /// storage must not abort the rest of the wipe. Call after the session
  /// has been logged out (fresh in-memory state), so nothing re-reads the
  /// keys while they are being removed.
  static Future<void> wipeAccountStorage() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      for (final key in prefs.getKeys().toList()) {
        if (wipedKeys.contains(key) || key.startsWith(peerKeyPrefix)) {
          await prefs.remove(key);
        }
      }
    } catch (_) {
      // Best-effort: without the plugin there is nothing stored anyway.
    }
  }

  static String _hashPin(String pin, Uint8List salt) {
    final derivator = PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
      ..init(Pbkdf2Parameters(salt, iterations, 32));
    final derived = derivator.process(utf8.encode(pin));
    return base64Encode(derived);
  }

  static Uint8List _randomBytes(int count) {
    final random = Random.secure();
    return Uint8List.fromList(
      List<int>.generate(count, (_) => random.nextInt(256)),
    );
  }
}
