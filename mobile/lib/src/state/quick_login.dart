import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Credentials encrypted at rest behind a local 4–6 digit PIN.
///
/// The blob holds the account password (and the optional server-side account
/// PIN) so the next app start can sign in with nothing but the local PIN.
/// The key is derived from that PIN with PBKDF2-HMAC-SHA256 and the payload
/// is sealed with AES-256-GCM, so a wrong PIN fails authentication instead of
/// yielding garbage.
class QuickLoginStore {
  QuickLoginStore._();

  static const _prefsKey = 'quick_login_v1';
  static const _iterations = 100000;

  /// Credentials staged by the sign-in form, committed only after the server
  /// accepts the login (never persisted for a failed attempt).
  static ({
    String username,
    String password,
    String? serverPin,
    String localPin,
  })? _pending;

  /// True when an encrypted blob is stored on this device.
  static Future<bool> hasSaved() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getString(_prefsKey) != null;
    } catch (_) {
      // Platform channel missing (tests) — treat as "no quick login".
      return false;
    }
  }

  /// Username shown on the PIN gate; null when nothing is stored.
  static Future<String?> savedUsername() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      if (raw == null) return null;
      final map = jsonDecode(raw) as Map<String, dynamic>;
      final username = map['u'];
      return username is String && username.isNotEmpty ? username : null;
    } catch (_) {
      return null;
    }
  }

  /// Remembers what the sign-in form wants to persist after a successful
  /// login. Call with the quick-login switch off (or empty [localPin]) to
  /// discard any staged data instead.
  static void stagePending({
    required String username,
    required String password,
    String? serverPin,
    required String localPin,
  }) {
    if (localPin.isEmpty) {
      _pending = null;
      return;
    }
    _pending = (
      username: username,
      password: password,
      serverPin: (serverPin == null || serverPin.isEmpty) ? null : serverPin,
      localPin: localPin,
    );
  }

  /// Drops staged credentials without touching the stored blob.
  static void clearPending() => _pending = null;

  /// Called when the server accepted a login/register: persists the staged
  /// blob, or — when nothing was staged — removes a stale blob belonging to
  /// a different account (account switch without opting in again).
  static Future<void> onAuthSuccess(String username) async {
    final pending = _pending;
    _pending = null;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (pending != null) {
        await prefs.setString(
          _prefsKey,
          await _seal(
            username: pending.username,
            password: pending.password,
            serverPin: pending.serverPin,
            localPin: pending.localPin,
          ),
        );
        return;
      }
      final raw = prefs.getString(_prefsKey);
      if (raw == null) return;
      final stored = (jsonDecode(raw) as Map<String, dynamic>)['u'];
      if (stored is String && stored != username) {
        await prefs.remove(_prefsKey);
      }
    } catch (_) {
      // Best-effort persistence; a failed write only skips quick login.
    }
  }

  /// Called when the server rejected a login: staged data must not survive,
  /// otherwise a later unrelated success would store wrong credentials.
  static void onAuthFailure() => _pending = null;

  /// Decrypts the stored credentials with [pin]; null on wrong PIN or when
  /// nothing is stored.
  static Future<
    ({
      String username,
      String password,
      String? serverPin,
    })?
  >
  unlock(String pin) async {
    if (!RegExp(r'^\d{4,6}$').hasMatch(pin)) return null;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      if (raw == null) return null;
      final map = jsonDecode(raw) as Map<String, dynamic>;
      final username = map['u'];
      final saltB64 = map['s'];
      final ivB64 = map['i'];
      final sealedB64 = map['c'];
      if (username is! String ||
          saltB64 is! String ||
          ivB64 is! String ||
          sealedB64 is! String) {
        return null;
      }
      final key = _deriveKey(pin, base64Decode(saltB64));
      final cipher = GCMBlockCipher(AESEngine())
        ..init(
          false,
          ParametersWithIV<KeyParameter>(
            KeyParameter(key),
            base64Decode(ivB64),
          ),
        );
      final plain = utf8.decode(cipher.process(base64Decode(sealedB64)));
      final payload = jsonDecode(plain) as Map<String, dynamic>;
      final password = payload['p'];
      if (password is! String) return null;
      final serverPin = payload['n'];
      return (
        username: username,
        password: password,
        serverPin: serverPin is String && serverPin.isNotEmpty
            ? serverPin
            : null,
      );
    } on InvalidCipherTextException {
      return null;
    } on ArgumentError {
      // Corrupt blob or bad padding — same user-facing outcome: no unlock.
      return null;
    } on FormatException {
      return null;
    }
  }

  /// Removes the stored blob (gate "Remove quick login").
  static Future<void> remove() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_prefsKey);
    } catch (_) {
      // Best-effort.
    }
    _pending = null;
  }

  static Future<String> _seal({
    required String username,
    required String password,
    required String? serverPin,
    required String localPin,
  }) async {
    final salt = _randomBytes(16);
    final iv = _randomBytes(12);
    final key = _deriveKey(localPin, salt);
    final cipher = GCMBlockCipher(AESEngine())
      ..init(
        true,
        ParametersWithIV<KeyParameter>(KeyParameter(key), iv),
      );
    final payload = <String, String>{'p': password};
    if (serverPin != null) payload['n'] = serverPin;
    final sealed = cipher.process(utf8.encode(jsonEncode(payload)));
    return jsonEncode(<String, String>{
      'v': '1',
      'u': username,
      's': base64Encode(salt),
      'i': base64Encode(iv),
      'c': base64Encode(sealed),
    });
  }

  static Uint8List _deriveKey(String pin, Uint8List salt) {
    final derivator = PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
      ..init(Pbkdf2Parameters(salt, _iterations, 32));
    return derivator.process(utf8.encode(pin));
  }

  static Uint8List _randomBytes(int count) {
    final random = Random.secure();
    return Uint8List.fromList(
      List<int>.generate(count, (_) => random.nextInt(256)),
    );
  }
}
