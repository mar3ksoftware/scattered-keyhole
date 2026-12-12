// ── Media HTTP client ──────────────────────────────────────────────────────
//
// `PUT`/`GET /media/:id` against the backend's plain fetch server (the
// same origin as the Socket.IO connection, minus `/socket.io/`). Only the
// opaque ciphertext ever travels over this channel — keys and descriptors
// stay inside E2EE messages.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

/// Outcome of a media download: raw ciphertext on `ready`, a 404 on
/// `expired`, anything else on `error`.
class MediaFetchResult {
  const MediaFetchResult._(this.status, this.bytes);

  const MediaFetchResult.ready(Uint8List bytes) : this._('ready', bytes);

  const MediaFetchResult.expired() : this._('expired', null);

  const MediaFetchResult.error() : this._('error', null);

  /// `'ready' | 'expired' | 'error'`.
  final String status;

  /// Raw download bytes (present only for `ready`); verification and
  /// decryption happen in the controller, so fakes only move bytes.
  final Uint8List? bytes;
}

/// An upload failure carrying the exact user-facing text from the contract.
class MediaUploadException implements Exception {
  const MediaUploadException(this.message);

  final String message;

  @override
  String toString() => 'MediaUploadException: $message';
}

/// Transport contract for the `/media` HTTP endpoints. Tests fake this.
abstract interface class MediaClient {
  /// Sends the ciphertext as `PUT /media/:id`. Returns true only on 201;
  /// throws [MediaUploadException] with the mapped contract error text.
  /// [room] is the item-11.4 room claim (group media only).
  Future<bool> upload({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
    String? room,
  });

  /// Item 11.1: sends one ciphertext part as `PUT /media/:id/part/:i`.
  /// `'stored'` = landed, `'network'` = caller should re-check status,
  /// throws [MediaUploadException] for contract errors (413/507/…).
  Future<String> putPart({
    required String fileId,
    required int index,
    required Uint8List part,
    required String token,
    required Map<String, String> planHeaders,
    String? room,
  });

  /// Item 11.1: asks `GET /media/:id/status` which parts the server holds;
  /// null means "no session" (404/network) — re-upload everything.
  Future<List<int>?> fetchParts({required String fileId, required String token});

  /// Item 11.1: seals the session as `POST /media/:id/commit`. Returns
  /// `'ok'`, `'incomplete'` (409 — top up and retry) or `'network'`;
  /// throws [MediaUploadException] for contract errors.
  Future<String> commit({required String fileId, required String token, String? room});

  /// Fetches the ciphertext as `GET /media/:id`.
  Future<MediaFetchResult> download({
    required String fileId,
    required String token,
  });

  /// Sends the avatar ciphertext as `PUT /avatar/:id` (item 10.1). Same
  /// auth and error contract as [upload].
  Future<bool> uploadAvatar({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
  });

  /// Fetches the avatar ciphertext as `GET /avatar/:id`.
  Future<MediaFetchResult> downloadAvatar({
    required String fileId,
    required String token,
  });
}

/// [MediaClient] backed by `dart:io`'s [HttpClient].
class HttpMediaClient implements MediaClient {
  HttpMediaClient({required this.baseUrl})
    : _baseUrl = baseUrl.endsWith('/')
          ? baseUrl.substring(0, baseUrl.length - 1)
          : baseUrl;

  /// Server origin, e.g. `http://10.0.2.2:3000`.
  final String baseUrl;
  final String _baseUrl;
  final HttpClient _http = HttpClient();

  @override
  Future<bool> upload({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
    String? room,
  }) => _put(
    'media/$fileId${_roomQuery(room)}',
    ciphertext: ciphertext,
    token: token,
  );

  @override
  Future<String> putPart({
    required String fileId,
    required int index,
    required Uint8List part,
    required String token,
    required Map<String, String> planHeaders,
    String? room,
  }) async {
    try {
      final request = await _http.putUrl(
        Uri.parse('$_baseUrl/media/$fileId/part/$index${_roomQuery(room)}'),
      );
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      request.headers.contentType = ContentType('application', 'octet-stream');
      planHeaders.forEach(request.headers.set);
      request.add(part);
      final response = await request.close();
      final body = await _collect(response);
      final status = response.statusCode;
      if (status == HttpStatus.ok || status == HttpStatus.created) return 'stored';
      if (status == HttpStatus.tooManyRequests &&
          _readErrorCode(body) == 'rate_limited') {
        // Transient backpressure — the caller backs off and re-checks.
        return 'network';
      }
      throw MediaUploadException(_uploadErrorText(status, body));
    } on MediaUploadException {
      rethrow;
    } catch (_) {
      return 'network';
    }
  }

  @override
  Future<List<int>?> fetchParts({required String fileId, required String token}) async {
    try {
      final request = await _http.getUrl(Uri.parse('$_baseUrl/media/$fileId/status'));
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      final response = await request.close();
      final body = await _collect(response);
      if (response.statusCode != HttpStatus.ok) return null;
      final decoded = jsonDecode(utf8.decode(body));
      if (decoded is! Map || decoded['parts'] is! List) return null;
      return (decoded['parts'] as List)
          .whereType<num>()
          .map((value) => value.toInt())
          .toList(growable: false);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<String> commit({required String fileId, required String token, String? room}) async {
    try {
      final request = await _http.postUrl(
        Uri.parse('$_baseUrl/media/$fileId/commit${_roomQuery(room)}'),
      );
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      final response = await request.close();
      final body = await _collect(response);
      final status = response.statusCode;
      if (status == HttpStatus.ok || status == HttpStatus.created) return 'ok';
      if (status == HttpStatus.conflict) return 'incomplete';
      throw MediaUploadException(_uploadErrorText(status, body));
    } on MediaUploadException {
      rethrow;
    } catch (_) {
      return 'network';
    }
  }

  @override
  Future<bool> uploadAvatar({
    required String fileId,
    required Uint8List ciphertext,
    required String token,
  }) => _put('avatar/$fileId', ciphertext: ciphertext, token: token);

  Future<bool> _put(
    String path, {
    required Uint8List ciphertext,
    required String token,
  }) async {
    try {
      final request = await _http.putUrl(Uri.parse('$_baseUrl/$path'));
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      request.headers.contentType = ContentType(
        'application',
        'octet-stream',
      );
      request.add(ciphertext);
      final response = await request.close();
      final body = await _collect(response);
      if (response.statusCode == HttpStatus.created) return true;
      throw MediaUploadException(_uploadErrorText(response.statusCode, body));
    } on MediaUploadException {
      rethrow;
    } on IOException {
      throw const MediaUploadException('Upload failed. Please try again.');
    } catch (_) {
      throw const MediaUploadException('Upload failed. Please try again.');
    }
  }

  static String _roomQuery(String? room) =>
      room != null && room.isNotEmpty ? '?room=${Uri.encodeComponent(room)}' : '';

  @override
  Future<MediaFetchResult> download({
    required String fileId,
    required String token,
  }) => _get('media', fileId: fileId, token: token);

  @override
  Future<MediaFetchResult> downloadAvatar({
    required String fileId,
    required String token,
  }) => _get('avatar', fileId: fileId, token: token);

  Future<MediaFetchResult> _get(
    String segment, {
    required String fileId,
    required String token,
  }) async {
    try {
      final request = await _http.getUrl(Uri.parse('$_baseUrl/$segment/$fileId'));
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      final response = await request.close();
      final body = await _collect(response);
      if (response.statusCode == HttpStatus.ok) {
        return MediaFetchResult.ready(Uint8List.fromList(body));
      }
      if (response.statusCode == HttpStatus.notFound) {
        return MediaFetchResult.expired();
      }
      return MediaFetchResult.error();
    } catch (_) {
      return MediaFetchResult.error();
    }
  }

  Future<List<int>> _collect(HttpClientResponse response) async {
    final bytes = <int>[];
    await for (final chunk in response) {
      bytes.addAll(chunk);
    }
    return bytes;
  }

  static String _uploadErrorText(int statusCode, List<int> body) {
    if (statusCode == HttpStatus.insufficientStorage) {
      // Item 11.4: storage pressure replaces the old quota code.
      return 'Server storage is full. Please try again later.';
    }
    if (statusCode == HttpStatus.requestEntityTooLarge) {
      return 'File is too large.';
    }
    if (statusCode == HttpStatus.unauthorized) {
      return 'Not connected. Please try again.';
    }
    if (statusCode == HttpStatus.tooManyRequests) {
      final reason = _readErrorCode(body);
      if (reason == 'quota_exceeded') {
        return 'Server storage is full. Please try again later.';
      }
      return 'Too many uploads. Please wait a moment.';
    }
    return 'Upload failed. Please try again.';
  }

  static String? _readErrorCode(List<int> body) {
    try {
      final decoded = jsonDecode(utf8.decode(body));
      if (decoded is Map && decoded['error'] is String) {
        return decoded['error'] as String;
      }
    } catch (_) {
      return null;
    }
    return null;
  }
}
