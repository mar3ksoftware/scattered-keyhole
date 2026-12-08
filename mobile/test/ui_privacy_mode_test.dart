// Privacy-only mode (the privacy dial): the global toggle in the settings
// sheet flips the controller, persists per device, and reverts in one tap.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

void main() {
  late FakeSocketService fake;
  late ChatController controller;

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    fake = FakeSocketService();
    controller = makeController(fake);
  });

  tearDown(() => controller.dispose());

  testWidgets('privacy mode toggle flips the dial, persists and reverts',
      (tester) async {
    usePhoneSize(tester);
    await pumpApp(tester, controller);
    signIn(fake);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-settings')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Privacy'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('privacy-mode')), findsOneWidget);
    expect(controller.privacyOnly, isFalse);
    // Durable default: a timerless conversation stamps no exp.
    expect(controller.timerSecondsFor(ConversationTarget.dm('bob')), 0);

    await tester.tap(find.byKey(const Key('privacy-mode')));
    await tester.pumpAndSettle();

    expect(controller.privacyOnly, isTrue);
    // The dial is per device and survives reloads.
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getBool('privacy_mode'), isTrue);
    // Unset conversations now read as the 24h privacy default.
    expect(controller.timerSecondsFor(ConversationTarget.dm('bob')), 86400);
    // An explicit per-conversation timer still wins.
    controller.setDisappearing('dm:bob', 604800);
    expect(controller.timerSecondsFor(ConversationTarget.dm('bob')), 604800);

    // One toggle back: durable again, explicit timer untouched.
    await tester.tap(find.byKey(const Key('privacy-mode')));
    await tester.pumpAndSettle();
    expect(controller.privacyOnly, isFalse);
    expect(controller.timerSecondsFor(ConversationTarget.dm('bob')), 604800);
    expect((await SharedPreferences.getInstance()).getBool('privacy_mode'), isFalse);
  });
}
