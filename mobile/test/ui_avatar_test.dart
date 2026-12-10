// Item 10.1 (widget): UserAvatar letter/image/clear rendering and the
// settings Avatar control (labels, disclosure, enable states).

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/state/avatar_store.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/ui/widgets/avatar_settings_panel.dart';
import 'package:scattered_keyhole/src/ui/widgets/user_avatar.dart';
import 'package:scattered_keyhole/src/utils/avatar.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

/// Minimal 1×1 red PNG — a decodable image for Image.memory.
const String kOnePixelPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8'
    'z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

class FakeAvatarSource implements AvatarSource {
  final Map<String, AvatarEntry> entries = <String, AvatarEntry>{};
  final Map<String, Uint8List> images = <String, Uint8List>{};
  int imageCalls = 0;

  @override
  AvatarEntry? avatarOf(String username) => entries[username];

  @override
  Future<Uint8List?> avatarImage(String username) async {
    imageCalls++;
    final f = entries[username]?.f;
    return f == null ? null : images[f];
  }

  @override
  String displayNameOf(String username) =>
      username == 'alice' ? 'Alice' : username;
}

AvatarEntry _entry(String f, int ts) => AvatarEntry(
      f: f,
      k: 'QUJD',
      i: 'REVG',
      s: 'U0hB',
      ts: ts,
    );

/// Controller stand-in with a scripted own-avatar presence: the panel
/// gates "Remove avatar" on avatarOf(me), which the real store only fills
/// after a full upload flow.
class StubAvatarController extends ChatController {
  StubAvatarController(this.fake, {required this.hasAvatar})
      : super(
          socket: fake,
          errorClearDelay: const Duration(days: 1),
          sharedKeyTimeoutMs: 50,
        );

  final FakeSocketService fake;
  final bool hasAvatar;

  @override
  AvatarEntry? avatarOf(String username) =>
      hasAvatar ? _entry('own-file', 1) : null;
}

void main() {
  late FakeAvatarSource source;

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    source = FakeAvatarSource();
  });

  Future<void> pumpAvatar(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: UserAvatar(source: source, username: 'alice', size: 40),
          ),
        ),
      ),
    );
    // Two frames: first mounts the FutureBuilder, second picks up the
    // resolved bytes from the fake source.
    await tester.pump();
    await tester.pump();
  }

  testWidgets('no mapping shows the display-name letter on a tinted circle',
      (tester) async {
    await pumpAvatar(tester);
    expect(find.text('A'), findsOneWidget);
    expect(find.byType(Image), findsNothing);
    expect(source.imageCalls, 0); // no mapping = no fetch attempt
  });

  testWidgets('a mapping with bytes renders the image, not the letter',
      (tester) async {
    source.entries['alice'] = _entry('f-1', 100);
    source.images['f-1'] = base64Decode(kOnePixelPngBase64);
    await pumpAvatar(tester);
    expect(find.byType(Image), findsOneWidget);
    expect(find.text('A'), findsNothing);
    expect(source.imageCalls, 1);
  });

  testWidgets('a clear announcement reverts to the letter', (tester) async {
    source.entries['alice'] = _entry('f-1', 100);
    source.images['f-1'] = base64Decode(kOnePixelPngBase64);
    await pumpAvatar(tester);
    expect(find.byType(Image), findsOneWidget);

    source.entries['alice'] = _entry('', 200); // clear wins by ts
    await pumpAvatar(tester);
    expect(find.byType(Image), findsNothing);
    expect(find.text('A'), findsOneWidget);
  });

  group('AvatarSettingsPanel', () {
    Future<StubAvatarController> pumpPanel(
      WidgetTester tester, {
      required bool hasAvatar,
    }) async {
      final fake = FakeSocketService();
      final controller = StubAvatarController(fake, hasAvatar: hasAvatar);
      addTearDown(controller.dispose);
      signIn(fake, username: 'alice');
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: AvatarSettingsPanel(controller: controller),
            ),
          ),
        ),
      );
      await tester.pump();
      return controller;
    }

    testWidgets(
        'shows the control, disclosure and disables Remove with no avatar',
        (tester) async {
      await pumpPanel(tester, hasAvatar: false);

      expect(find.text('Avatar'), findsOneWidget);
      expect(find.text('Choose photo'), findsOneWidget);
      expect(find.text('Remove avatar'), findsOneWidget);
      expect(
        find.text(
          'Your avatar is encrypted on your device before upload. The '
          'server stores only an unreadable blob it cannot decrypt, and '
          'it never learns which image is yours. Contacts decrypt it '
          'with keys exchanged in chat. Avatars are off until you '
          'choose one.',
        ),
        findsOneWidget,
      );
      final remove = tester.widget<OutlinedButton>(
        find.ancestor(
          of: find.text('Remove avatar'),
          matching: find.byType(OutlinedButton),
        ),
      );
      expect(remove.onPressed, isNull);
    });

    testWidgets('enables Remove once the mapping holds an avatar',
        (tester) async {
      await pumpPanel(tester, hasAvatar: true);

      final remove = tester.widget<OutlinedButton>(
        find.ancestor(
          of: find.text('Remove avatar'),
          matching: find.byType(OutlinedButton),
        ),
      );
      expect(remove.onPressed, isNotNull);
    });
  });
}
