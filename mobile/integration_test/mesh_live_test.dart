// Item 13 live E2E — the 3-person mesh leg on a REAL Linux desktop client
// (web x2 are driven by Playwright in mesh3.mjs; this client is driven at
// controller level with real Socket.IO transport and real WebRTC media).
//
// The driver passes its config through a file — environment variables are
// not guaranteed to reach the app process on every device:
//   /tmp/opencode/item13/mesh_config.txt   server=/mobile=/w1=/w2=/group=
// Handshake files in the same directory:
//   mesh_webs_ready.txt  written by the driver once both web users exist
//   mesh_ready.txt       written here once the group is created
//   mesh_done.txt        written by the driver after its assertions
//
// Normally spawned by mesh3.mjs:
//   flutter test integration_test/mesh_live_test.dart -d linux
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:scattered_keyhole/src/models/group_call.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';

const String _syncDir = '/tmp/opencode/item13';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final configFile = File('$_syncDir/mesh_config.txt');
  final live = configFile.existsSync();

  testWidgets('three-person mesh: chat, hand, speaker ring', (tester) async {
    final config = <String, String>{};
    for (final line in configFile.readAsLinesSync()) {
      final idx = line.indexOf('=');
      if (idx <= 0) continue;
      config[line.substring(0, idx)] = line.substring(idx + 1);
    }
    final url = config['server'] ?? 'http://localhost:3000';
    final mobileUser = config['mobile']!;
    final w1 = config['w1']!;
    final w2 = config['w2']!;
    final groupName = config['group']!;

    final controller = ChatController.forServer(serverUrl: url);
    addTearDown(controller.dispose);

    controller.register(mobileUser, 'E2ePass1!');
    await _waitFor(() => controller.me != null, 'mobile registered');

    // The server only accepts members that already exist.
    await _waitForFile('$_syncDir/mesh_webs_ready.txt', 'web users registered');

    controller.createGroup(groupName, <String>[w1, w2]);
    await _waitFor(
      () => controller.groups.any((g) => g.name == groupName),
      'group visible on mobile',
    );
    final group = controller.groups.firstWhere((g) => g.name == groupName);
    File('$_syncDir/mesh_ready.txt').writeAsStringSync('ready');

    await controller.joinGroupCall(group.groupId);
    await _waitFor(
      () => controller.groupCallState == GroupCallState.active,
      'mobile in the call',
      const Duration(seconds: 30),
    );
    // The roster carries remote peers only — the server excludes the
    // joiner and the web UI adds itself back just for display.
    await _waitFor(
      () => controller.groupCallParticipants.length == 2,
      'two remote mesh peers',
      const Duration(seconds: 30),
    );

    // web → mobile in-call chat (E2EE over the mesh).
    await _waitFor(
      () => controller.groupCallChat
          .any((m) => m.text.contains('mesh hello from web')),
      'web chat received',
      const Duration(seconds: 30),
    );
    expect(
      await controller.sendGroupCallChat('mesh hello from mobile'),
      isTrue,
      reason: 'mobile in-call chat send failed: ${controller.error}',
    );

    // web raises a hand; the badge must reach the mobile roster. The hand
    // map is keyed by userId, so resolve the web user's id first.
    String? w1Id;
    await _waitFor(
      () {
        for (final user in controller.users) {
          if (user.username == w1) {
            w1Id = user.userId;
            return true;
          }
        }
        return false;
      },
      'web user in the mobile roster',
      const Duration(seconds: 30),
    );
    await _waitFor(
      () => controller.groupCallHands[w1Id] == true,
      'web hand seen on mobile',
      const Duration(seconds: 30),
    );
    controller.toggleGroupHand();

    // Speaker ring: LiveKit-free mesh samples inbound audio levels locally;
    // the web peers publish fake-device audio with a real signal.
    await _waitFor(
      () => controller.groupSpeakingUserId != null,
      'speaker ring picks a remote speaker',
      const Duration(seconds: 30),
    );

    await _waitForFile('$_syncDir/mesh_done.txt', 'web driver finished');
    controller.leaveGroupCall();
    await _waitFor(
      () => controller.groupCallState == GroupCallState.idle,
      'mobile left the call',
      const Duration(seconds: 15),
    );
  }, timeout: const Timeout(Duration(minutes: 4)), skip: !live);
}

Future<void> _waitFor(
  bool Function() cond,
  String what, [
  Duration timeout = const Duration(seconds: 15),
]) async {
  final deadline = DateTime.now().add(timeout);
  while (DateTime.now().isBefore(deadline)) {
    if (cond()) return;
    await Future<void>.delayed(const Duration(milliseconds: 150));
  }
  fail('timeout waiting for: $what');
}

Future<void> _waitForFile(String path, String what) async {
  await _waitFor(() => File(path).existsSync(), what, const Duration(minutes: 3));
}
