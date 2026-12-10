// Cross-client (web <-> mobile) E2EE avatar check against a live backend:
// a mobile client receives a web peer's avatar announcement over the real
// Socket.IO transport, fetches the ciphertext blob over GET /avatar/:id,
// verifies + decrypts it, then announces its own avatar back so the web
// client can render it.
//
// Skipped unless RUN_LIVE_E2E=1 (requires backend on SERVER_URL and two
// registered web peers online with a driving browser):
//   RUN_LIVE_E2E=1 flutter test test/e2ee_avatar_live_test.dart
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';

void main() {
  final live = Platform.environment['RUN_LIVE_E2E'] == '1';
  final url = Platform.environment['SERVER_URL'] ?? 'http://localhost:3000';
  // The two web peers driven by the browser side of this check.
  final webAlice = Platform.environment['WEB_PEER_USERNAME'] ?? 'walice';
  final webBob = Platform.environment['WEB_PEER_2'] ?? 'wbob';

  test(
    'mobile receives a web avatar announcement and announces its own back',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final mName = 'mobx_$suffix';
      final mobile = ChatController.forServer(serverUrl: url);
      addTearDown(mobile.dispose);

      mobile.joinAsGuest(mName);
      await _waitFor(() => mobile.me != null, 'mobile joined');
      await _waitFor(
        () => mobile.users.any((u) => u.username == webAlice),
        'web peer in roster',
      );
      await _waitFor(
        () => mobile.e2ee.hasSharedKey(webAlice),
        'shared key with web peer',
      );
      // The web client pushes its avatar when the key becomes ready.
      await _waitFor(
        () => mobile.avatarOf(webAlice) != null,
        'web avatar announce diverted into the mapping',
      );
      await _waitFor(() => mobile.mediaToken != null, 'media token');

      // Fetch + sha verify + decrypt over the live /avatar contract.
      final bytes = await mobile.avatarImage(webAlice);
      expect(bytes, isNotNull,
          reason: 'avatar blob fetch/decrypt failed: ${mobile.error}');
      expect(bytes, isNotEmpty, reason: 'empty avatar blob');
      final Uint8List b = bytes!;
      final isJpeg = b[0] == 0xFF && b[1] == 0xD8;
      final isPng =
          b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47;
      expect(isJpeg || isPng, isTrue,
          reason: 'decrypted blob is not an image (web re-encodes to JPEG)');

      // Announce back: needs an established key with the web peer that
      // will render it (bob watches the sidebar).
      await _waitFor(
        () => mobile.e2ee.hasSharedKey(webBob),
        'shared key with second web peer',
      );
      expect(await mobile.setAvatar(_avatarPng()), isTrue,
          reason: 'setAvatar failed: ${mobile.error}');
      await _waitFor(
        () => mobile.avatarOf(mName) != null,
        'own mapping set locally',
      );
      // Optional hold: lets the orchestrating check observe the web peer
      // fetching + rendering the announce while this session is online.
      final hold = int.tryParse(Platform.environment['HOLD_SECONDS'] ?? '') ?? 0;
      if (hold > 0) {
        await Future<void>.delayed(Duration(seconds: hold));
      }
    },
    timeout: const Timeout(Duration(seconds: 90)),
    skip: !live,
  );
}

// 1x1 red PNG: a valid decode target for the dart:ui pipeline.
Uint8List _avatarPng() => base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8'
      'z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    );

Future<void> _waitFor(bool Function() cond, String what) async {
  final deadline = DateTime.now().add(const Duration(seconds: 15));
  while (DateTime.now().isBefore(deadline)) {
    if (cond()) return;
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }
  fail('timeout waiting for: $what');
}
