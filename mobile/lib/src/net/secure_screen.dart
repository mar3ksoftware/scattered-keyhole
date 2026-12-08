// ── Secure screen flag (privacy-only mode) ─────────────────────────────────
//
// When privacy mode is on, Android sets FLAG_SECURE on the window so
// screenshots and recents previews are blocked (the platform allows this
// natively). Best-effort: any channel failure leaves the UI untouched.

import 'dart:io';

import 'package:flutter/services.dart';

abstract final class SecureScreen {
  static const MethodChannel _channel = MethodChannel('scattered_keyhole/media');

  /// Adds or clears FLAG_SECURE on Android; no-op elsewhere.
  static Future<void> set(bool secure) async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<bool>(
        'setSecure',
        <String, Object?>{'secure': secure},
      );
    } catch (_) {
      // Best-effort: screenshot blocking is a bonus, never a hard failure.
    }
  }
}
