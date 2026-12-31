import 'dart:convert';

import '../models/json_utils.dart';
import '../models/media.dart';
import '../models/poll.dart';
import 'avatar.dart';

/// Maximum length of a reply excerpt shown on a bubble.
const int kReplyExcerptMax = 140;

/// A parsed payload envelope. Mirrors the frontend's `parseEnvelope`.
class ParsedEnvelope {
  final String? text;
  final MediaDescriptor? media;
  final PollDefinition? poll;
  final String? raw;
  final Map<String, dynamic>? reply;
  final String? systemText;
  final AvatarEntry? avatar;

  /// Item 11.1: optional caption and album extras riding a media envelope.
  /// A malformed one drops just that key (drop-never-reject).
  final String? mediaCap;
  final List<MediaDescriptor>? mediaAlbum;

  /// Disappearance deadline (spec C) parsed from the top-level `exp` field;
  /// null when absent or malformed (drop-never-reject).
  final int? expiresAt;

  /// Item 15.1: burn-on-read delay in seconds parsed from the top-level
  /// `burn` field; null when absent or malformed (drop-never-reject). Rides
  /// inside the ciphertext — the server never learns the flag.
  final int? burnSeconds;

  const ParsedEnvelope({
    this.text,
    this.media,
    this.poll,
    this.raw,
    this.reply,
    this.expiresAt,
    this.burnSeconds,
    this.systemText,
    this.avatar,
    this.mediaCap,
    this.mediaAlbum,
  });

  bool get isText => text != null;
  bool get isMedia => media != null;
  bool get isPoll => poll != null;
  bool get isRaw => raw != null;
  bool get isSystem => systemText != null;
  bool get isAvatar => avatar != null;
}

Map<String, dynamic>? _parseReplyRef(dynamic value) {
  if (value is! Map) return null;
  final id = value['id'];
  final u = value['u'];
  final e = value['e'];
  if (id is String && u is String && e is String) {
    return {'id': id, 'u': u, 'e': e};
  }
  return null;
}

/// Upper bound for a sane `exp`: doubles beyond `2^53` are absurd timestamps
/// and are dropped like any other malformed value (spec C).
const int _kMaxExpDouble = 9007199254740991; // 2^53 - 1

/// Parses the envelope's `exp` field (spec C): a finite number > 0 rides
/// along as the expiry, anything else (string, NaN, <= 0, absurd) drops the
/// field only so the message still renders and simply never expires.
int? _parseExpiresAt(Map<Object?, Object?> envelope) {
  final raw = envelope['exp'];
  if (raw is int) return raw > 0 ? raw : null;
  if (raw is double) {
    if (!raw.isFinite || raw <= 0 || raw > _kMaxExpDouble) return null;
    return raw.toInt();
  }
  return null;
}

/// Item 15.1 burn-on-read bounds (seconds), mirroring the web client.
const int kBurnMinSeconds = 1;
const int kBurnMaxSeconds = 3600;

/// Parses the envelope's `burn` field (item 15.1): an integer within
/// 1..3600 rides along, anything else (string, double, null, out of range)
/// drops the field only so the message still renders and simply never burns.
int? _parseBurnSeconds(Map<Object?, Object?> envelope) {
  final raw = envelope['burn'];
  if (raw is int && raw >= kBurnMinSeconds && raw <= kBurnMaxSeconds) {
    return raw;
  }
  return null;
}

/// Parses a decrypted payload exactly like the frontend's `parseEnvelope`:
/// JSON parse failure → raw; `t === 'media'` → descriptor (malformed → raw);
/// `t === 'text'` → text plus optional reply (`b` must be a string, else raw);
/// `t === 'poll'` → definition appended after text (malformed → raw);
/// any other `t` → raw.
ParsedEnvelope parseEnvelope(String decrypted) {
  Object? parsed;
  try {
    parsed = jsonDecode(decrypted);
  } on FormatException {
    return ParsedEnvelope(raw: decrypted);
  }
  if (parsed is! Map) return ParsedEnvelope(raw: decrypted);

  final envelope = parsed;
  final expiresAt = _parseExpiresAt(envelope);
  final t = envelope['t'];

  if (t == 'media') {
    final descriptor = MediaDescriptor.tryFromJson(envelope);
    if (descriptor == null) {
      return ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
    }
    // Item 11.1: `cap`/`al` are best-effort — a bad key drops that key only.
    final rawCap = envelope['cap'];
    final mediaCap = rawCap is String && rawCap.length <= maxCaptionLength
        ? rawCap
        : null;
    List<MediaDescriptor>? mediaAlbum;
    final rawAlbum = envelope['al'];
    if (rawAlbum is List && rawAlbum.isNotEmpty && rawAlbum.length < maxAlbumAttachments) {
      final items = <MediaDescriptor>[];
      var valid = true;
      for (final item in rawAlbum) {
        final parsedItem = MediaDescriptor.tryFromJson(item);
        if (parsedItem == null) {
          valid = false;
          break;
        }
        items.add(parsedItem);
      }
      if (valid) mediaAlbum = items;
    }
    return ParsedEnvelope(
      media: descriptor,
      mediaCap: mediaCap,
      mediaAlbum: mediaAlbum,
      expiresAt: expiresAt,
    );
  }

  if (t == 'avatar') {
    // Diverted by every receive path before rendering (item 10.1); the
    // variant keeps the unwrap total so a stray one never shows JSON.
    final entry = parseAvatarEnvelope(decrypted);
    return entry != null
        ? ParsedEnvelope(avatar: entry)
        : ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
  }

  if (t == 'text') {
    final b = envelope['b'];
    if (b is! String) return ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
    return ParsedEnvelope(
      text: b,
      reply: _parseReplyRef(envelope['r']),
      expiresAt: expiresAt,
      burnSeconds: _parseBurnSeconds(envelope),
    );
  }

  if (t == 'poll') {
    final poll = PollDefinition.fromEnvelope(asJsonMap(envelope));
    if (poll == null) return ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
    return ParsedEnvelope(
      poll: poll,
      reply: _parseReplyRef(envelope['r']),
      expiresAt: expiresAt,
    );
  }

  if (t == 'system') {
    final text = envelope['text'];
    if (text is! String || text.isEmpty || text.length > 500) {
      return ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
    }
    return ParsedEnvelope(systemText: text, expiresAt: expiresAt);
  }

  return ParsedEnvelope(raw: decrypted, expiresAt: expiresAt);
}

/// Wraps a text send in the canonical envelope `{t:'text', b, r?, exp?, burn?}`.
/// [exp] is the disappearance deadline in epoch ms; omit it (or pass null)
/// for a timer-off send (spec C). [burn] (item 15.1) is the burn-on-read
/// delay in seconds; out-of-range values are omitted rather than rejected
/// so a bad caller still sends the message (it simply never burns).
String wrapTextEnvelope(
  String body, [
  Map<String, dynamic>? reply,
  int? exp,
  int? burn,
]) {
  final envelope = <String, dynamic>{'t': 'text', 'b': body};
  if (reply != null) envelope['r'] = reply;
  if (exp != null) envelope['exp'] = exp;
  if (burn != null && burn >= kBurnMinSeconds && burn <= kBurnMaxSeconds) {
    envelope['burn'] = burn;
  }
  return jsonEncode(envelope);
}

/// Wraps a poll send in the canonical envelope
/// `{t:'poll', q, o, m?, c?, exp?}` (spec B1). Returns null when the
/// definition fails validation (same rules as receive) or a quiz carries
/// no valid correct answers.
String? wrapPollEnvelope(
  String question,
  List<String> options, [
  int? exp,
  String mode = 'single',
  List<int>? correct,
]) {
  final poll = PollDefinition.fromEnvelope({
    'q': question,
    'o': options,
    'm': mode,
    'c': ?correct,
  });
  if (poll == null) return null;
  if (mode == 'quiz' &&
      (poll.correct == null || poll.correct!.isEmpty)) {
    return null;
  }
  return jsonEncode({
    't': 'poll',
    ...poll.toEnvelope(),
    'exp': ?exp,
  });
}

/// The `exp` stamp for a send under a timer of [seconds] (spec C): now +
/// seconds in ms, or null when the timer is off so no field is written.
int? expForTimer(int seconds, int nowMs) =>
    seconds > 0 ? nowMs + seconds * 1000 : null;

/// Builds the wire reply ref `{id, u, e}` (spec C4).
Map<String, dynamic> buildReplyRef({
  required String id,
  required String username,
  required String excerpt,
}) {
  return {'id': id, 'u': username, 'e': excerpt};
}

/// Excerpt of a reply target: first [kReplyExcerptMax] chars of [text].
String excerptOf(String text) {
  if (text.length <= kReplyExcerptMax) return text;
  return text.substring(0, kReplyExcerptMax);
}

/// Reply excerpt for a message body: media targets use the file name or
/// `"Attachment"`, poll targets use the question, text targets use the body
/// (≤140 chars).
String replyExcerptFor(String body, {String? mediaName, PollDefinition? poll}) {
  if (mediaName != null) {
    return excerptOf(mediaName.isEmpty ? 'Attachment' : mediaName);
  }
  if (poll != null) return excerptOf(poll.question);
  return excerptOf(body);
}
