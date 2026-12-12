import 'dart:convert';

import 'json_utils.dart';

/// Lowercase UUID v4, the only accepted `fileId` shape.
final RegExp _fileIdPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
);

/// Largest plaintext file the backend accepts for rich media (16 MiB).
const int maxMediaBytes = 16 * 1024 * 1024;

/// Item 11.1: documents/files ride the same pipeline with a higher cap
/// (mirrors backend `MAX_FILE_BYTES`).
const int maxFileBytes = 100 * 1024 * 1024;

/// Caption + album limits (item 11.1), mirrored from the web client.
const int maxCaptionLength = 500;
const int maxAlbumAttachments = 10;

/// Document/file MIME allowlist — the client-side gate for the file path
/// (the server never parses types).
const Set<String> fileMimeAllowlist = <String>{
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/zip',
};

bool isFileMime(String mime) => fileMimeAllowlist.contains(mime);

/// Size cap by category: files up to [maxFileBytes], rich media up to
/// [maxMediaBytes].
int sizeCapForMime(String mime) => isFileMime(mime) ? maxFileBytes : maxMediaBytes;

/// The `t === 'media'` plaintext envelope carried inside an E2EE message.
///
/// The descriptor is the whole attachment: file id, AES-GCM key material,
/// ciphertext integrity hash and display metadata. None of it ever reaches
/// the server unencrypted.
class MediaDescriptor {
  const MediaDescriptor({
    required this.fileId,
    required this.key,
    required this.iv,
    required this.sha256,
    required this.mime,
    required this.size,
    this.w,
    this.h,
    this.name,
    this.d,
    this.n,
    this.cs,
  });

  /// Parses a decoded envelope object, throwing [FormatException] when any
  /// field fails its validation rule.
  factory MediaDescriptor.fromJson(Map<String, dynamic> json) {
    if (json['t'] != 'media') {
      throw const FormatException('envelope type');
    }
    if (json['v'] != 1) {
      throw const FormatException('envelope version');
    }

    final fileId = json['fileId'];
    if (fileId is! String || !_fileIdPattern.hasMatch(fileId)) {
      throw const FormatException('fileId');
    }

    final key = _readSizedBase64(json['key'], 32);
    final iv = _readSizedBase64(json['iv'], 12);
    final sha256 = _readSizedBase64(json['sha256'], 32);

    final mime = json['mime'];
    if (mime is! String || mime.isEmpty) {
      throw const FormatException('mime');
    }

    final size = _readPositiveInt(json['size']);
    if (size == null || size > sizeCapForMime(mime)) {
      throw const FormatException('size');
    }

    // Chunked upload (item 11.1): `n`/`cs` are a matched pair; a
    // present-but-malformed value rejects the envelope (the ciphertext
    // cannot be decrypted without it), n <= 1 normalizes away.
    final rawN = json['n'];
    final rawCs = json['cs'];
    int? n;
    int? cs;
    if (rawN != null) {
      final nValue = _readPositiveInt(rawN);
      final csValue = _readPositiveInt(rawCs);
      if (nValue == 1 && (rawCs == null || rawCs == 1)) {
        // Single chunk — equivalent to an absent pair.
      } else if (nValue != null && nValue > 1 && nValue <= 512 && csValue != null && csValue <= 8 * 1024 * 1024) {
        final lastPlain = size - (nValue - 1) * csValue;
        if (lastPlain <= 0 || lastPlain > csValue) {
          throw const FormatException('chunk layout');
        }
        n = nValue;
        cs = csValue;
      } else {
        throw const FormatException('n/cs');
      }
    } else if (rawCs != null) {
      throw const FormatException('cs without n');
    }

    final hasW = json.containsKey('w');
    final hasH = json.containsKey('h');
    int? w;
    int? h;
    if (hasW || hasH) {
      if (!hasW || !hasH) {
        throw const FormatException('w/h must appear together');
      }
      w = _readPositiveInt(json['w']);
      h = _readPositiveInt(json['h']);
      if (w == null || h == null) {
        throw const FormatException('w/h');
      }
    }

    final name = json['name'];
    String? normalizedName;
    if (name != null) {
      if (name is! String) throw const FormatException('name');
      normalizedName = name;
    }

    // Voice duration: a bad value drops the field instead of rejecting the
    // whole message (B2) — the bubble just shows no duration.
    final rawDuration = json['d'];
    final duration =
        rawDuration is num && rawDuration > 0 && rawDuration <= 300
            ? rawDuration.toDouble()
            : null;

    return MediaDescriptor(
      fileId: fileId,
      key: key,
      iv: iv,
      sha256: sha256,
      mime: mime,
      size: size,
      w: w,
      h: h,
      name: normalizedName,
      d: duration,
      n: n,
      cs: cs,
    );
  }

  /// Reception rule: try the plaintext as JSON, require a non-array object
  /// with `t === 'media'` and `v === 1`, then validate every field — any
  /// failure returns null and the message stays plain text.
  static MediaDescriptor? tryParse(String plaintext) {
    try {
      final decoded = jsonDecode(plaintext);
      if (decoded is! Map<String, dynamic>) return null;
      return MediaDescriptor.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  /// [tryParse] for an already-decoded JSON value (used by wire models).
  static MediaDescriptor? tryFromJson(Object? value) {
    if (value is! Map) return null;
    try {
      return MediaDescriptor.fromJson(asJsonMap(value));
    } catch (_) {
      return null;
    }
  }

  final String fileId;
  final String key;
  final String iv;
  final String sha256;
  final String mime;
  final int size;
  final int? w;
  final int? h;
  final String? name;

  /// Voice duration in seconds (B2): only kept when `0 < d <= 300`.
  final double? d;

  /// Chunked upload (item 11.1): present only when `n > 1`. The ciphertext
  /// on the server is `n` independently sealed parts; nonce = iv XOR the
  /// LE32 chunk index in the first four bytes. `cs` is the plaintext chunk
  /// size.
  final int? n;
  final int? cs;

  Map<String, dynamic> toJson() => <String, dynamic>{
    't': 'media',
    'v': 1,
    'fileId': fileId,
    'key': key,
    'iv': iv,
    'sha256': sha256,
    'mime': mime,
    'size': size,
    if (w != null) 'w': w,
    if (h != null) 'h': h,
    if (name != null) 'name': name,
    if (d != null) 'd': d,
    if (n != null) 'n': n,
    if (cs != null) 'cs': cs,
  };

  static String _readSizedBase64(Object? value, int expectedLength) {
    if (value is! String) throw const FormatException('base64 field');
    final bytes = base64Decode(value);
    if (bytes.length != expectedLength) {
      throw FormatException('expected $expectedLength bytes');
    }
    return value;
  }

  static int? _readPositiveInt(Object? value) {
    if (value is! num) return null;
    if (value != value.truncate()) return null;
    final integer = value.toInt();
    return integer > 0 ? integer : null;
  }
}

/// Payload of the `media:token` server event: a bearer token for the
/// `/media` HTTP endpoints.
class MediaTokenPayload {
  const MediaTokenPayload({required this.token});

  factory MediaTokenPayload.fromJson(Map<String, dynamic> json) {
    return MediaTokenPayload(token: readString(json['token']));
  }

  final String token;

  Map<String, String> toJson() => <String, String>{'token': token};
}
