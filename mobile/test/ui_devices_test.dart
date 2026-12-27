// Item 14: Settings → Devices & push sheet — device rows with role badges,
// the link-a-device QR/code flow entry points, and the capability-gated
// Push toggle (hidden on the F-Droid noop bridge, visible when capable).

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/state/device_id.dart';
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

  Future<void> openDevicesTab(WidgetTester tester) async {
    usePhoneSize(tester);
    await pumpApp(tester, controller);
    signIn(fake);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('open-settings')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Devices'));
    await tester.pumpAndSettle();
  }

  DeviceDto row(String id, String name, {String kind = 'self', bool revoked = false}) =>
      DeviceDto(
        deviceId: id,
        name: name,
        kind: kind,
        createdAt: 1766000000000,
        lastSeenAt: 1766000600000,
        expiresAt: null,
        revoked: revoked,
        pushEnabled: false,
        tokenSet: false,
        connected: true,
      );

  testWidgets('renders device rows with self/linked/revoked badges', (tester) async {
    await openDevicesTab(tester);
    expect(find.text('Devices & push'), findsOneWidget);

    final selfId = DeviceIdentity.getDeviceId();
    fake.fire(
      ChatEvents.deviceListResult,
      DeviceListResultPayload(devices: <DeviceDto>[
        row(selfId, 'Mobile app'),
        row('dev_linked1', 'Tablet', kind: 'linked'),
        row('dev_dead', 'Old phone', revoked: true),
      ]),
    );
    await tester.pumpAndSettle();

    expect(find.text('Mobile app'), findsOneWidget);
    expect(find.text('Tablet'), findsOneWidget);
    expect(find.text('Old phone'), findsOneWidget);
    expect(find.text('This device'), findsOneWidget);
    expect(find.text('Linked device'), findsOneWidget);
    expect(find.text('Revoked'), findsOneWidget);
    // Revoked rows lose their revoke button; live ones keep it.
    expect(find.text('Revoke'), findsNWidgets(2));
  });

  testWidgets('push toggle is hidden without bridge capability', (tester) async {
    await openDevicesTab(tester);
    // makeController uses the default noop bridge.
    expect(find.byKey(const Key('push-toggle')), findsNothing);
    expect(find.text('Push notifications'), findsNothing);
  });

  testWidgets('push toggle appears when the bridge is capable', (tester) async {
    // Capability is controller-level: flip the devices view directly, the
    // same way the play flavor's ChatController does after bridge probe.
    controller.devices.setPushSupported(true);
    await openDevicesTab(tester);

    expect(find.byKey(const Key('push-toggle')), findsOneWidget);
    expect(
      find.textContaining('no sender, no conversation'),
      findsOneWidget,
    );
  });

  testWidgets('link-a-device section offers the pairing entry point', (tester) async {
    await openDevicesTab(tester);
    expect(find.text('Link a device'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'Start'), findsOneWidget);
    expect(find.text('Enter pairing code'), findsOneWidget);
    expect(find.text('Pair'), findsOneWidget);
  });

  testWidgets('starting a pairing shows the code and cancel action', (tester) async {
    await openDevicesTab(tester);
    await tester.tap(find.widgetWithText(TextButton, 'Start'));
    await tester.pumpAndSettle();

    // The controller asked the server to open a session…
    expect(fake.countOf(ChatEvents.devicePairCreate), 1);
    // …and the created session renders as a copyable code with a QR.
    fake.fire(
      ChatEvents.devicePairCreated,
      const DevicePairCreatedPayload(
        pairingId: 'p1',
        code: 'ABCD2345',
        expiresAt: 9000000000000,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('ABCD2345'), findsOneWidget);
    expect(find.text('Cancel'), findsOneWidget);
    expect(find.byType(QrImageView), findsOneWidget);
  });
}
