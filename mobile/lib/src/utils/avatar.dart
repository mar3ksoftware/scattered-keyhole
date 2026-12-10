// ── E2EE avatars (item 10.1) ─────────────────────────────────────────────
//
// The avatar key + fileId travel inside the existing encrypted DM/group
// message path as envelope `{t:'avatar', b:{f,k,i,s,ts}}`. The server only
// ever stores opaque ciphertext; recipients persist a local mapping
// `username -> AvatarEntry` (last-wins by ts) and fetch + decrypt the blob.

import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import '../crypto/media_crypto.dart';

/// Server cap for one avatar blob (mirrors backend MAX_AVATAR_BYTES).
const int kMaxAvatarBytes = 128 * 1024;

/// Output edge length: 256px, square.
const int kAvatarSize = 256;

/// One user's avatar mapping: blob id, AES key, IV, ciphertext sha256 and
/// the sender-clock timestamp used for last-wins.
class AvatarEntry {
  const AvatarEntry({
    required this.f,
    required this.k,
    required this.i,
    required this.s,
    required this.ts,
  });

  final String f;
  final String k;
  final String i;
  final String s;
  final int ts;

  /// A clear announcement (`f: ''`) drops the mapping on the receiver.
  bool get isClear => f.isEmpty;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'f': f,
    'k': k,
    'i': i,
    's': s,
    'ts': ts,
  };

  static AvatarEntry? fromJson(Map<Object?, Object?> json) {
    final f = json['f'];
    final k = json['k'];
    final i = json['i'];
    final s = json['s'];
    final ts = json['ts'];
    if (f is! String || k is! String || i is! String || s is! String) return null;
    if (ts is! int || ts <= 0) return null;
    if (f.isEmpty) return AvatarEntry(f: '', k: '', i: '', s: '', ts: ts);
    if (!_isBase64(k) || !_isBase64(i) || !_isBase64(s)) return null;
    return AvatarEntry(f: f, k: k, i: i, s: s, ts: ts);
  }
}

bool _isBase64(String value) {
  if (value.isEmpty || value.length % 4 != 0) return false;
  return RegExp(r'^[A-Za-z0-9+/]+={0,2}$').hasMatch(value);
}

int? _parseTs(Object? raw) {
  if (raw is int) return raw > 0 ? raw : null;
  if (raw is double && raw.isFinite && raw > 0 && raw <= 9007199254740991) {
    return raw.toInt();
  }
  return null;
}

/// Strict avatar-envelope parse. Returns null for anything that is not a
/// well-formed `{t:'avatar', b:{f,k,i,s,ts}}` — a malformed envelope never
/// reaches the mapping (the message flow falls back to raw, as elsewhere).
AvatarEntry? parseAvatarEnvelope(String plaintext) {
  Object? parsed;
  try {
    parsed = jsonDecode(plaintext);
  } on FormatException {
    return null;
  }
  if (parsed is! Map) return null;
  if (parsed['t'] != 'avatar') return null;
  final body = parsed['b'];
  if (body is! Map) return null;
  final f = body['f'];
  final ts = _parseTs(body['ts']);
  if (f is! String || ts == null) return null;
  if (f.isEmpty) return AvatarEntry(f: '', k: '', i: '', s: '', ts: ts);
  final k = body['k'];
  final i = body['i'];
  final s = body['s'];
  if (k is! String || i is! String || s is! String) return null;
  if (!_isBase64(k) || !_isBase64(i) || !_isBase64(s)) return null;
  return AvatarEntry(f: f, k: k, i: i, s: s, ts: ts);
}

/// Canonical wire form; clear = `{'f': '', 'ts'}` only (spec wire step 1).
String wrapAvatarEnvelope(AvatarEntry entry) {
  if (entry.isClear) {
    return jsonEncode(<String, dynamic>{
      't': 'avatar',
      'b': <String, dynamic>{'f': '', 'ts': entry.ts},
    });
  }
  return jsonEncode(<String, dynamic>{'t': 'avatar', 'b': entry.toJson()});
}

/// Client pipeline: decode → center-crop square → resize 256×256 →
/// re-encode PNG via dart:ui PictureRecorder. The re-encode IS the scrub:
/// the output is fresh encoder bytes with no EXIF/XMP/IPTC chunks that
/// could have ridden the input. Returns null on any decode or size
/// failure (fail closed — nothing is uploaded).
Future<Uint8List?> prepareAvatar(Uint8List bytes) async {
  if (bytes.isEmpty || bytes.length > 16 * 1024 * 1024) return null;
  ui.Image? source;
  ui.Image? square;
  try {
    final codec = await ui.instantiateImageCodec(bytes);
    final frame = await codec.getNextFrame();
    source = frame.image;
    final side = math.min(source.width, source.height);
    if (side <= 0) return null;
    final sx = (source.width - side) / 2;
    final sy = (source.height - side) / 2;
    final recorder = ui.PictureRecorder();
    final canvas = ui.Canvas(recorder);
    canvas.drawImageRect(
      source,
      ui.Rect.fromLTWH(sx, sy, side.toDouble(), side.toDouble()),
      ui.Rect.fromLTWH(0, 0, kAvatarSize.toDouble(), kAvatarSize.toDouble()),
      ui.Paint()..filterQuality = ui.FilterQuality.medium,
    );
    final picture = recorder.endRecording();
    square = await picture.toImage(kAvatarSize, kAvatarSize);
    final data = await square.toByteData(format: ui.ImageByteFormat.png);
    if (data == null) return null;
    final png = Uint8List.sublistView(data);
    if (png.isEmpty || png.length > kMaxAvatarBytes) return null;
    return Uint8List.fromList(png);
  } catch (_) {
    return null;
  } finally {
    source?.dispose();
    square?.dispose();
  }
}

/// Fresh AES-256-GCM envelope fields for one avatar blob.
({String key, String iv, String sha256, Uint8List ciphertext}) encryptAvatar(
  Uint8List plain,
) {
  final key = randomBytes32();
  final iv = randomIv12();
  final ciphertext = encryptBytes(plain, key, iv);
  return (
    key: base64Encode(key),
    iv: base64Encode(iv),
    sha256: sha256Base64(ciphertext),
    ciphertext: ciphertext,
  );
}
