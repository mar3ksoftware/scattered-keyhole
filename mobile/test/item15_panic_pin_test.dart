// Item 15.3: panic (duress) PIN + local wipe — store semantics over a
// mocked SharedPreferences, plus the sign-in form's duress gate.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/state/panic_pin.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

void main() {
  group('PanicPinStore', () {
    setUp(() {
      SharedPreferences.setMockInitialValues(<String, Object>{});
    });

    test('arm → match → clear round-trips', () async {
      expect(await PanicPinStore.hasPanicPin(), isFalse);
      expect(await PanicPinStore.matches('4242'), isFalse, reason: 'disarmed');

      await PanicPinStore.setPanicPin('4242');
      expect(await PanicPinStore.hasPanicPin(), isTrue);
      expect(await PanicPinStore.matches('4242'), isTrue);
      expect(await PanicPinStore.matches('4243'), isFalse, reason: 'near miss');
      expect(await PanicPinStore.matches('1234'), isFalse);

      await PanicPinStore.clear();
      expect(await PanicPinStore.hasPanicPin(), isFalse);
      expect(await PanicPinStore.matches('4242'), isFalse);
    });

    test('the PIN itself is never stored and every arm salts anew', () async {
      await PanicPinStore.setPanicPin('9876');
      final prefs = await SharedPreferences.getInstance();
      final first = prefs.getString(PanicPinStore.prefsKey) ?? '';
      expect(first, isNotEmpty);
      expect(first.contains('9876'), isFalse, reason: 'no plaintext PIN');

      await PanicPinStore.setPanicPin('9876');
      final second = prefs.getString(PanicPinStore.prefsKey) ?? '';
      expect(second, isNot(first), reason: 'fresh salt + hash per arm');
      expect(await PanicPinStore.matches('9876'), isTrue);
    });

    test('malformed PINs are refused', () async {
      for (final bad in <String>['123', '1234567', 'abcd', '', '12 34']) {
        expect(
          () => PanicPinStore.setPanicPin(bad),
          throwsA(isA<FormatException>()),
          reason: bad,
        );
      }
      expect(await PanicPinStore.hasPanicPin(), isFalse);
    });

    test('isPanicUnlock needs an empty password AND an armed match', () async {
      expect(await PanicPinStore.isPanicUnlock('', '4242'), isFalse);

      await PanicPinStore.setPanicPin('4242');
      expect(await PanicPinStore.isPanicUnlock('', '4242'), isTrue);
      expect(
        await PanicPinStore.isPanicUnlock('hunter22', '4242'),
        isFalse,
        reason: 'a password present means a real sign-in, never a wipe',
      );
      expect(await PanicPinStore.isPanicUnlock('', '0000'), isFalse);
      expect(await PanicPinStore.isPanicUnlock('', ''), isFalse);
    });

    test('a corrupt record never matches', () async {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(PanicPinStore.prefsKey, 'not json');
      expect(await PanicPinStore.hasPanicPin(), isTrue);
      expect(await PanicPinStore.matches('4242'), isFalse);

      await prefs.setString(
        PanicPinStore.prefsKey,
        '{"v":2,"s":"aa","h":"bb"}',
      );
      expect(
        await PanicPinStore.matches('4242'),
        isFalse,
        reason: 'unknown version is rejected',
      );
    });

    test(
      'the wipe drops account keys and keeps device prefs + the duress path',
      () async {
        final prefs = await SharedPreferences.getInstance();
        await PanicPinStore.setPanicPin('4242');
        for (final key in PanicPinStore.wipedKeys) {
          await prefs.setString(key, 'account-data');
        }
        await prefs.setString('e2ee_peer_key_alice', '{"pub":"k"}');
        await prefs.setString('privacy_mode', 'true');
        await prefs.setString('server_url', 'http://example.test');

        await PanicPinStore.wipeAccountStorage();

        for (final key in PanicPinStore.wipedKeys) {
          expect(prefs.getString(key), isNull, reason: '$key must be gone');
        }
        expect(
          prefs.getString('e2ee_peer_key_alice'),
          isNull,
          reason: 'peer key records go too',
        );
        expect(
          prefs.getString('privacy_mode'),
          'true',
          reason: 'device preference survives',
        );
        expect(
          prefs.getString('server_url'),
          'http://example.test',
          reason: 'device preference survives',
        );
        expect(
          prefs.getString(PanicPinStore.prefsKey),
          isNotNull,
          reason: 'the duress path stays armed',
        );
        expect(await PanicPinStore.matches('4242'), isTrue);
      },
    );
  });

  group('sign-in duress gate', () {
    late FakeSocketService fake;
    late ChatController controller;

    setUp(() {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      fake = FakeSocketService();
      controller = makeController(fake);
    });

    tearDown(() => controller.dispose());

    testWidgets('panic PIN with no password wipes local state, never logs in', (
      tester,
    ) async {
      usePhoneSize(tester);
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('e2ee_identity_scalar', 'secret-scalar');
      await prefs.setString('e2ee_peer_key_bob', '{"pub":"k"}');
      await PanicPinStore.setPanicPin('4242');

      await pumpApp(tester, controller);
      // Seed the quick-login blob only after the auth screen made its
      // gate decision (it flips the UI to the PIN gate in initState) —
      // the wipe must still remove it.
      await prefs.setString('quick_login_v1', '{"u":"alice"}');

      // Username + password stay empty; only the PIN field is filled.
      await tester.enterText(find.byType(TextField).at(2), '4242');
      await tester.tap(find.widgetWithText(ElevatedButton, 'Sign In'));
      await tester.pumpAndSettle();

      expect(
        fake.payloadsOf(ChatEvents.userLogin),
        isEmpty,
        reason: 'the server is never contacted',
      );
      expect(controller.me, isNull, reason: 'fresh-install look');
      expect(prefs.getString('e2ee_identity_scalar'), isNull);
      expect(prefs.getString('e2ee_peer_key_bob'), isNull);
      expect(prefs.getString('quick_login_v1'), isNull);
      expect(
        prefs.getString(PanicPinStore.prefsKey),
        isNotNull,
        reason: 'the duress path stays armed',
      );
      // The PIN field is blank again — nothing about the prior account
      // stays in the form.
      expect(find.widgetWithText(TextField, '4242'), findsNothing);
    });

    testWidgets('settings Privacy tab arms and removes the panic PIN', (
      tester,
    ) async {
      usePhoneSize(tester);
      await pumpApp(tester, controller);
      signIn(fake);
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('open-settings')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Privacy'));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('panic-pin-status')), findsOneWidget);
      expect(find.textContaining('the server is never told'), findsOneWidget);
      expect(find.text('Off'), findsOneWidget);

      await tester.enterText(find.byKey(const Key('panic-pin-input')), '4242');
      await tester.ensureVisible(find.byKey(const Key('panic-pin-arm')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('panic-pin-arm')));
      await tester.pumpAndSettle();

      expect(await PanicPinStore.matches('4242'), isTrue);
      expect(find.text('Armed'), findsOneWidget);

      await tester.ensureVisible(find.byKey(const Key('panic-pin-remove')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('panic-pin-remove')));
      await tester.pumpAndSettle();
      expect(await PanicPinStore.hasPanicPin(), isFalse);
      expect(find.text('Off'), findsOneWidget);
    });

    testWidgets('a wrong PIN with no password is a plain failed sign-in', (
      tester,
    ) async {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('e2ee_identity_scalar', 'secret-scalar');
      await PanicPinStore.setPanicPin('4242');

      await pumpApp(tester, controller);
      usePhoneSize(tester);

      await tester.enterText(find.byType(TextField).at(0), 'alice');
      await tester.enterText(find.byType(TextField).at(2), '0000');
      await tester.tap(find.widgetWithText(ElevatedButton, 'Sign In'));
      await tester.pumpAndSettle();

      expect(find.text('Password is required'), findsOneWidget);
      expect(
        prefs.getString('e2ee_identity_scalar'),
        'secret-scalar',
        reason: 'no wipe without an armed match',
      );
      expect(await PanicPinStore.matches('4242'), isTrue);
    });
  });
}
