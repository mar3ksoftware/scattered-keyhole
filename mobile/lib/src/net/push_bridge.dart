// ── Push delivery capability (Item 14) ─────────────────────────────────────
//
// The F-Droid build (`lib/main.dart`) boots with [NoopPushBridge]: no
// Firebase, no token, no push toggle in the UI. The play build
// (`lib/main_play.dart`) swaps in the FCM bridge — the ONLY difference
// between the flavors is this object. Capability drives the UI: the
// Settings → Devices & push toggle renders only when the bridge has it.

import 'dart:async';

abstract interface class PushBridge {
  /// Whether this build can deliver pushes at all (play = true).
  bool get hasCapability;

  /// Asks the OS for notification permission (no-op on Android <13
  /// semantics handled by the plugin; noop bridge never prompts).
  Future<void> requestPermission();

  /// The current FCM token, or null when unavailable/undeliverable.
  Future<String?> getToken();

  /// Fires when the provider rotates the token (re-register on change).
  Stream<String> get onTokenRefresh;
}

/// WebSocket-only bridge: no capability, no token, no listeners.
class NoopPushBridge implements PushBridge {
  const NoopPushBridge();

  @override
  bool get hasCapability => false;

  @override
  Future<void> requestPermission() async {}

  @override
  Future<String?> getToken() async => null;

  @override
  Stream<String> get onTokenRefresh => const Stream<String>.empty();
}
