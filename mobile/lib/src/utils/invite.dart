// ── Item 12.1: invite link build/parse (mobile) ──
// Link format: sk://join?room=<groupId>&key=<base64url 32 bytes>. The
// plaintext key lives only in the link/QR; the server is ever shown
// base64url(sha256(key)). Dart counterpart of `frontend/src/lib/invite.ts`.

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/digests/sha256.dart';

const _keyRe = r'^[A-Za-z0-9_-]{43}$';
final _keyPattern = RegExp(_keyRe);

/// A parsed invite link: room id plus the plaintext join key.
class InviteLink {
  const InviteLink({required this.room, required this.key});

  final String room;
  final String key;
}

String buildInviteLink(String room, String key) =>
    'sk://join?room=${Uri.encodeComponent(room)}&key=${Uri.encodeComponent(key)}';

/// Accepts a full URL carrying `?join=<encoded link>`, a raw ?join= query
/// string, or a pasted sk:// link. Anything malformed returns null —
/// never throws.
InviteLink? parseInviteLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 2048) return null;

  final joinParam = _findJoinParam(trimmed);
  if (joinParam != null) {
    final decoded = _tryDecode(joinParam);
    if (decoded == null) return null;
    // Guard against recursive ?join= payloads.
    if (decoded.contains('?join=')) return null;
    return _parseSkLink(decoded);
  }
  return _parseSkLink(trimmed);
}

/// Percent-decode; malformed escapes yield null (never throws).
String? _tryDecode(String value) {
  try {
    return Uri.decodeComponent(value);
  } on FormatException {
    return null;
  } on ArgumentError {
    // Uri.decodeComponent reports broken escapes as ArgumentError.
    return null;
  }
}

/// Pull the `join` query parameter out of a URL or query string.
String? _findJoinParam(String value) {
  final queryStart = value.indexOf('?');
  if (queryStart == -1) return null;
  final query = value.substring(queryStart + 1);
  for (final pair in query.split('&')) {
    final eq = pair.indexOf('=');
    if (eq == -1) continue;
    if (pair.substring(0, eq) == 'join') return pair.substring(eq + 1);
  }
  return null;
}

InviteLink? _parseSkLink(String value) {
  const prefix = 'sk://join?';
  if (!value.startsWith(prefix)) return null;
  String? room;
  String? key;
  for (final pair in value.substring(prefix.length).split('&')) {
    final eq = pair.indexOf('=');
    if (eq == -1) return null;
    final name = pair.substring(0, eq);
    final rawValue = pair.substring(eq + 1);
    final decoded = _tryDecode(rawValue);
    if (decoded == null) return null;
    if (name == 'room') {
      if (room != null) return null;
      room = decoded;
    } else if (name == 'key') {
      if (key != null) return null;
      key = decoded;
    }
    // Unknown params are ignored (forward compatible).
  }
  if (room == null || key == null) return null;
  if (room.isEmpty || room.length > 128) return null;
  if (!_keyPattern.hasMatch(key)) return null;
  return InviteLink(room: room, key: key);
}

String _base64UrlNoPad(List<int> bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

/// 32 random bytes as base64url — the plaintext join key.
String generateInviteKey() {
  final bytes = Uint8List(32);
  final random = Random.secure();
  for (var i = 0; i < bytes.length; i++) {
    bytes[i] = random.nextInt(256);
  }
  return _base64UrlNoPad(bytes);
}

/// base64url(sha256(key)) — the only key material ever sent to the server.
String inviteKeyHash(String key) {
  final digest = SHA256Digest().process(utf8.encode(key));
  return _base64UrlNoPad(digest);
}
