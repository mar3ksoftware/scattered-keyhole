// Item 14 full-stack live E2E — the MOBILE side of a web -> mobile pairing.
// Skipped unless RUN_LIVE_E2E=1 (requires backend on SERVER_URL and the
// Playwright primary script to have written the pairing code file):
//   RUN_LIVE_E2E=1 flutter test test/e2e_device_link_live_test.dart
//
// Proves the cross-platform key-sync blob end to end: the web primary
// seals its real WebCrypto KeySyncExport to this device's ephemeral key,
// we open it with Dart crypto, adopt the identity, log in with a signed
// device:login, decrypt a live DM that arrived after linking (shared key
// came ONLY from the blob), then get kicked when the primary revokes us.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/state/linked_device.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

const dir = '/tmp/opencode/item14';

Future<Map<String, dynamic>> _waitForFile(String name, Duration timeout) async {
  final file = File('$dir/$name');
  final deadline = DateTime.now().add(timeout);
  while (!await file.exists()) {
    if (DateTime.now().isAfter(deadline)) {
      throw StateError('timeout waiting for $name');
    }
    await Future<void>.delayed(const Duration(milliseconds: 250));
  }
  return jsonDecode(await file.readAsString()) as Map<String, dynamic>;
}

Future<void> _waitUntil(
  bool Function() cond,
  String what,
  Duration timeout,
) async {
  final deadline = DateTime.now().add(timeout);
  while (!cond()) {
    if (DateTime.now().isAfter(deadline)) throw StateError('timeout: $what');
    await Future<void>.delayed(const Duration(milliseconds: 150));
  }
}

void mark(String name) {
  File('$dir/$name').writeAsStringSync(
    jsonEncode({'at': DateTime.now().millisecondsSinceEpoch}),
  );
}

void main() {
  final live = Platform.environment['RUN_LIVE_E2E'] == '1';
  final url = Platform.environment['SERVER_URL'] ?? 'http://localhost:3000';

  // SharedPreferences has no platform channel in the test process; the
  // linked-device record (and identity persistence) uses the in-memory mock.
  TestWidgetsFlutterBinding.ensureInitialized();
  SharedPreferences.setMockInitialValues(<String, Object>{});

  test(
    'web primary pairs this device, we decrypt a live DM, then get revoked',
    () async {
      if (!live) return;

      final pairing = await _waitForFile(
        'pair-code.json',
        const Duration(seconds: 180),
      );
      final code = pairing['code'] as String;
      final peer = pairing['peer'] as String;
      final proof = pairing['proof'] as String;

      final controller = ChatController.forServer(
        serverUrl: url,
        errorClearDelay: const Duration(seconds: 120),
      );
      addTearDown(controller.dispose);
      controller.connect();

      // Secondary role: accept the code, poll until the primary approves.
      await controller.devices.enterCode(code, 'Live secondary');
      await _waitUntil(
        () => controller.devices.view.linking?.phase == 'waiting',
        'pairing accepted (waiting for approval)',
        const Duration(seconds: 60),
      );

      var polls = 0;
      while (controller.devices.view.linking?.phase == 'waiting' && polls < 120) {
        controller.devices.pollStatus();
        polls += 1;
        await Future<void>.delayed(const Duration(milliseconds: 1200));
      }
      await _waitUntil(
        () => controller.devices.view.linking?.phase == 'linked',
        'linked phase after approval',
        const Duration(seconds: 60),
      );

      // Signed device:login succeeded — we are the account now.
      await _waitUntil(() => controller.me != null, 'logged in via device:login',
          const Duration(seconds: 30));
      expect(controller.me!.username, pairing['user']);
      expect(controller.me!.isGuest, isFalse);

      // The linked record is stored for reconnects.
      final record = await LinkedDeviceStore.load();
      expect(record, isNotNull);
      expect(record!.username, pairing['user']);
      mark('m-linked.json');

      // Key-sync proof: the DM arrives on THIS session and decrypts with a
      // shared key that only exist because the blob carried it.
      await _waitUntil(
        () => controller
            .messagesForPeer(peer)
            .any((m) => m.body?.contains('KEYSYNC-PROOF') ?? false),
        'proof DM decrypted',
        const Duration(seconds: 90),
      );
      final proofMsg = controller
          .messagesForPeer(peer)
          .firstWhere((m) => m.body?.contains('KEYSYNC-PROOF') ?? false);
      expect(proofMsg.body, proof);
      mark('m-decrypted.json');

      // Primary revokes us: kicked, error shown, local record cleared.
      await _waitUntil(
        () => controller.me == null,
        'kicked after revoke',
        const Duration(seconds: 90),
      );
      expect(controller.error, 'This device was revoked.');
      for (var i = 0; i < 100 && await LinkedDeviceStore.load() != null; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
      }
      expect(await LinkedDeviceStore.load(), isNull);
      mark('m-revoked.json');
    },
    timeout: const Timeout(Duration(minutes: 6)),
  );
}
