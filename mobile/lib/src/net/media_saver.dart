// ── Sequential media save manager (item 11.3) ─────────────────────────────
//
// Explicit saves only: the UI decides (privacy mode blocks before any
// bytes move), this queue guarantees one save at a time so bulk "Save all"
// never stampedes the disk or the platform share sheet. Files are written
// to the temp dir and handed to the OS share sheet — the user picks the
// final destination (Downloads, another app, …).

import 'dart:io';
import 'dart:typed_data';

import 'package:share_plus/share_plus.dart';

abstract final class MediaSaver {
  static Future<void> _chain = Future<void>.value();

  /// Queues one save; resolves true when the share sheet was invoked.
  static Future<bool> save({
    required Uint8List bytes,
    required String mime,
    required String? name,
  }) {
    final run = _chain.then((_) => _save(bytes: bytes, mime: mime, name: name));
    _chain = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  static Future<bool> _save({
    required Uint8List bytes,
    required String mime,
    required String? name,
  }) async {
    try {
      final directory = Directory('${Directory.systemTemp.path}/saved');
      directory.createSync(recursive: true);
      final file = File('${directory.path}/${_safeName(name, mime)}');
      await file.writeAsBytes(bytes, flush: true);
      await SharePlus.instance.share(
        ShareParams(files: <XFile>[XFile(file.path, mimeType: mime)]),
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Sanitized basename with an extension that matches [mime] (mirrors the
  /// opener's rules so shared files keep recognizable names).
  static String _safeName(String? name, String mime) {
    var base = name ?? '';
    final slash = base.lastIndexOf(RegExp(r'[/\\]'));
    if (slash != -1) base = base.substring(slash + 1);
    final cleaned = StringBuffer();
    for (final code in base.codeUnits) {
      if (code < 0x20 || (code >= 0x7F && code <= 0x9F)) continue;
      cleaned.writeCharCode(code);
    }
    var safe = cleaned.toString().replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
    if (safe.startsWith('.')) safe = safe.substring(1);
    if (!safe.contains('.')) safe = 'media.${_extensionFor(mime)}';
    if (safe.isEmpty) safe = 'media.${_extensionFor(mime)}';
    return safe;
  }

  static String _extensionFor(String mime) {
    return switch (mime) {
      'image/jpeg' => 'jpg',
      'image/png' => 'png',
      'image/webp' => 'webp',
      'image/gif' => 'gif',
      'video/mp4' => 'mp4',
      'video/webm' => 'webm',
      'video/quicktime' => 'mov',
      'audio/mp4' => 'm4a',
      'audio/mpeg' => 'mp3',
      'application/pdf' => 'pdf',
      'application/zip' => 'zip',
      _ => 'bin',
    };
  }
}
