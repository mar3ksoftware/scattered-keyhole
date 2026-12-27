// ── FCM push bridge (play flavor) ──────────────────────────────────────────
//
// Only imported from `lib/main_play.dart`, so the default (F-Droid) build
// never links Firebase. Token acquisition per spec: `firebase_messaging`
// returns the FCM token (on iOS it swaps the APNs token automatically and
// FCM routes to APNs server-side). Every failure degrades to "no token",
// never to a crash: push stays optional by design.

import 'package:firebase_messaging/firebase_messaging.dart';

import 'push_bridge.dart';

class FcmPushBridge implements PushBridge {
  FcmPushBridge({FirebaseMessaging? messaging})
    : _messaging = messaging ?? FirebaseMessaging.instance;

  final FirebaseMessaging _messaging;

  @override
  bool get hasCapability => true;

  @override
  Future<void> requestPermission() async {
    try {
      await _messaging.requestPermission(
        alert: true,
        badge: true,
        sound: false,
        provisional: true,
      );
    } catch (_) {
      // Denied / unavailable: getToken() will report what is possible.
    }
  }

  @override
  Future<String?> getToken() async {
    try {
      // The backend stores an FCM *registration token* for HTTP v1 sends;
      // the deprecated getToken() is still the API that returns one (the
      // replacement register()/onRegistered yields an installation id).
      // ignore: deprecated_member_use
      return await _messaging.getToken();
    } catch (_) {
      // Missing google-services.json or provider failure: no token.
      return null;
    }
  }

  @override
  // ignore: deprecated_member_use — registration-token rotation.
  Stream<String> get onTokenRefresh => _messaging.onTokenRefresh;
}
