// ── Play-flavor entry point (Item 14: FCM push) ────────────────────────────
//
// The F-Droid/development build boots from `lib/main.dart` with a noop
// PushBridge and never links Firebase. This entry point swaps in the FCM
// bridge so the Settings → Devices & push toggle appears:
//
//   flutter run -t lib/main_play.dart
//
// Requires a `google-services.json` (Firebase project) in `android/app`
// for token acquisition — without it the app still boots, WebSocket-only,
// exactly like the default flavor.

import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

import 'main.dart' show bootstrap;
import 'src/net/fcm_push_bridge.dart';
import 'src/net/push_bridge.dart';

Future<void> main() async {
  var firebaseReady = false;
  try {
    await Firebase.initializeApp();
    firebaseReady = true;
  } catch (error) {
    // Missing/invalid Firebase config: degrade to WebSocket-only instead
    // of crashing — push stays optional by design (no secrets logged).
    debugPrint('Push disabled (Firebase unavailable): $error');
  }
  await bootstrap(firebaseReady ? FcmPushBridge() : const NoopPushBridge());
}
