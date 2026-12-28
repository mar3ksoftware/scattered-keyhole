// Item 14: DevicesController state machine — primary approve flow (signed
// cert + sealed key sync), secondary link flow (import + linked record +
// signed device:login), revoke/login-error handling and the push wiring.
// The controller runs against the fake SocketService; all crypto is real.

import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/device_crypto.dart';
import 'package:scattered_keyhole/src/crypto/e2ee.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/net/push_bridge.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/state/device_id.dart';
import 'package:scattered_keyhole/src/state/devices_controller.dart';
import 'package:scattered_keyhole/src/state/linked_device.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

Future<void> waitFor(
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 5),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for condition');
    }
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

/// Push bridge with (or without) capability for wiring tests.
class FakePushBridge implements PushBridge {
  FakePushBridge({this.capable = true});

  final bool capable;
  int permissionCalls = 0;
  final StreamController<String> _refresh = StreamController<String>.broadcast();

  @override
  bool get hasCapability => capable;

  @override
  Future<void> requestPermission() async {
    permissionCalls += 1;
  }

  @override
  Future<String?> getToken() async => capable ? 'fcm-token-1' : null;

  @override
  Stream<String> get onTokenRefresh => _refresh.stream;

  void dispose() => _refresh.close();
}

void main() {
  late FakeSocketService fake;
  late DevicesController devices;
  late Map<String, dynamic>? imported;
  late List<String> notices;
  late List<String> loginErrors;
  int clock = 1766000000000;

  const exportedJson = '{"v":1,"identity":{},"peers":[]}';

  DevicesController build() {
    return DevicesController(
      socket: fake,
      exportKeySync: () async => exportedJson,
      importKeySync: (state) async => imported = state,
      getUserId: () => 'u-alice',
      now: () => clock,
      onLoginError: loginErrors.add,
      onNotice: notices.add,
    );
  }

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    fake = FakeSocketService();
    imported = null;
    notices = <String>[];
    loginErrors = <String>[];
    clock = 1766000000000;
    devices = build();
  });

  tearDown(() => devices.dispose());

  group('primary role', () {
    test('startLink opens a session and shows the code', () async {
      await devices.startLink('Mobile app');
      final create = fake.payloadsOf(ChatEvents.devicePairCreate).single
          as DevicePairCreatePayload;
      expect(create.name, 'Mobile app');
      expect(create.signPub, isNotEmpty);

      fake.fire(
        ChatEvents.devicePairCreated,
        DevicePairCreatedPayload(
          pairingId: 'p1',
          code: 'ABCD2345',
          expiresAt: clock + 600000,
        ),
      );
      expect(devices.view.pairing?.code, 'ABCD2345');
      expect(devices.view.pairing?.pairingId, 'p1');
    });

    test('approve signs a verifiable cert and seals the key sync', () async {
      // The test plays the secondary: fresh ECDH + ECDSA keys.
      final secondaryEnc = await generateKeyPair();
      final secondaryEncPub = await exportPublicKey(secondaryEnc.publicKey);
      final secondarySign = generateDeviceSigningKey();

      await devices.startLink('Mobile app');
      final create = fake.payloadsOf(ChatEvents.devicePairCreate).single
          as DevicePairCreatePayload;
      fake.fire(
        ChatEvents.devicePairCreated,
        DevicePairCreatedPayload(pairingId: 'p1', code: 'ABCD2345', expiresAt: clock + 600000),
      );
      fake.fire(
        ChatEvents.devicePairRequest,
        DevicePairRequestPayload(
          pairingId: 'p1',
          name: 'Other phone',
          encPub: secondaryEncPub,
          sigPub: secondarySign.publicKeyB64,
        ),
      );
      expect(devices.view.pairing?.deviceName, 'Other phone');

      await devices.approve();
      final approve = fake.payloadsOf(ChatEvents.devicePairApprove).single
          as DevicePairApprovePayload;
      expect(approve.pairingId, 'p1');

      // The cert carries the deterministic deviceId and a 30-day window.
      final cert = jsonDecode(approve.cert) as Map<String, dynamic>;
      expect(cert['v'], 1);
      expect(cert['userId'], 'u-alice');
      expect(cert['deviceId'], await linkedDeviceId(secondaryEncPub));
      expect(cert['name'], 'Other phone');
      expect(cert['encPub'], secondaryEncPub);
      expect(cert['sigPub'], secondarySign.publicKeyB64);
      expect(cert['iat'], clock);
      expect(cert['exp'], clock + 30 * 24 * 60 * 60 * 1000);

      // Signature verifies against the signPub from pair:create.
      expect(
        verifyDeviceSignature(create.signPub, approve.cert, approve.sig),
        isTrue,
      );

      // The sealed blob opens with the secondary's private key (PFS: the
      // primary's ephemeral key is gone).
      final opened = await openKeySync(approve.ciphertext, approve.iv, secondaryEnc);
      expect(opened, exportedJson);
    });

    test('deny refuses the pending request and clears the session', () async {
      await devices.startLink('Mobile app');
      fake.fire(
        ChatEvents.devicePairCreated,
        DevicePairCreatedPayload(pairingId: 'p1', code: 'ABCD2345', expiresAt: clock + 600000),
      );
      devices.deny();
      expect(
        (fake.payloadsOf(ChatEvents.devicePairDeny).single as PairingIdPayload).pairingId,
        'p1',
      );

      fake.fire(ChatEvents.devicePairDenied, const PairingIdPayload(pairingId: 'p1'));
      expect(devices.view.pairing, isNull);
    });
  });

  group('secondary role', () {
    /// Runs enterCode → accepted → status/approved and returns the accept
    /// payload so tests can inspect what this device published.
    Future<DevicePairAcceptPayload> linkThroughApproval() async {
      await devices.enterCode('ABCD2345', 'Mobile app');
      final accept = fake.payloadsOf(ChatEvents.devicePairAccept).single
          as DevicePairAcceptPayload;
      expect(accept.code, 'ABCD2345');

      fake.fire(
        ChatEvents.devicePairAccepted,
        const DevicePairAcceptedPayload(pairingId: 'p1'),
      );
      expect(devices.view.linking?.phase, 'waiting');

      devices.pollStatus();
      expect(
        (fake.payloadsOf(ChatEvents.devicePairStatus).single as PairingIdPayload).pairingId,
        'p1',
      );

      // The primary seals the export to the encPub we published.
      final blob = await sealKeySync(exportedJson, accept.encPub);
      fake.fire(
        ChatEvents.devicePairStatusResult,
        DevicePairStatusResultPayload(
          state: 'approved',
          username: 'alice',
          deviceId: await linkedDeviceId(accept.encPub),
          cert: '{"v":1}',
          keyBlob: KeySyncBlob(ciphertext: blob['ciphertext']!, iv: blob['iv']!),
        ),
      );
      await waitFor(() => fake.countOf(ChatEvents.deviceLogin) == 1);
      return accept;
    }

    test('approved pairing imports keys, saves the record and logs in', () async {
      final accept = await linkThroughApproval();

      // Key-sync import reached the injected handler with the sealed state.
      expect(imported, isNotNull);
      expect(imported!['v'], 1);

      // The linked-device record holds everything needed for later boots.
      final record = await LinkedDeviceStore.load();
      expect(record, isNotNull);
      expect(record!.deviceId, await linkedDeviceId(accept.encPub));
      expect(record.username, 'alice');

      // device:login signature verifies against our published sigPub.
      final login = fake.payloadsOf(ChatEvents.deviceLogin).single as DeviceLoginPayload;
      expect(login.deviceId, record.deviceId);
      final signKey = importDeviceSigningKey(record.sigPrivHex);
      expect(signKey.publicKeyB64, accept.sigPub);
      expect(
        verifyDeviceSignature(
          accept.sigPub,
          deviceLoginMessage(login.deviceId, login.ts),
          login.sig,
        ),
        isTrue,
      );

      // Success flips the view to linked and refreshes the device list.
      fake.fire(
        ChatEvents.deviceLoginSuccess,
        DeviceLoginSuccessPayload(userId: 'u-alice', username: 'alice', deviceId: record.deviceId),
      );
      expect(devices.view.linking?.phase, 'linked');
      expect(fake.countOf(ChatEvents.deviceList), greaterThanOrEqualTo(1));
    });

    test('a server error during linking fails the flow instead of polling to TTL', () async {
      await devices.enterCode('ABCD2345', 'Mobile app');
      fake.fire(
        ChatEvents.devicePairAccepted,
        const DevicePairAcceptedPayload(pairingId: 'p1'),
      );
      expect(devices.view.linking?.phase, 'waiting');

      // Invalid code / device cap / rate limit arrive as a generic ERROR.
      devices.handleError('Invalid or expired pairing code');
      expect(devices.view.linking?.phase, 'error');
      expect(devices.view.linking?.message, 'Invalid or expired pairing code');

      // The failed flow must stop polling: no device:pair:status after it.
      final before = fake.countOf(ChatEvents.devicePairStatus);
      devices.pollStatus();
      expect(fake.countOf(ChatEvents.devicePairStatus), before);
    });

    test('server errors outside a pairing flow leave the view alone', () async {
      devices.handleError('Rate limit exceeded');
      expect(devices.view.linking, isNull);
      expect(devices.view.pairing, isNull);
    });

    test('denied and expired statuses end the link attempt', () async {
      await devices.enterCode('ABCD2345', 'Mobile app');
      fake.fire(ChatEvents.devicePairAccepted, const DevicePairAcceptedPayload(pairingId: 'p1'));

      fake.fire(
        ChatEvents.devicePairStatusResult,
        const DevicePairStatusResultPayload(state: 'denied'),
      );
      await waitFor(() => devices.view.linking?.phase == 'denied');

      await devices.enterCode('ABCD2345', 'Mobile app');
      fake.fire(ChatEvents.devicePairAccepted, const DevicePairAcceptedPayload(pairingId: 'p2'));
      fake.fire(
        ChatEvents.devicePairStatusResult,
        const DevicePairStatusResultPayload(state: 'expired'),
      );
      await waitFor(() => devices.view.linking?.phase == 'expired');
      expect(fake.countOf(ChatEvents.deviceLogin), 0);
    });

    test('status polling is ignored while pending', () async {
      await devices.enterCode('ABCD2345', 'Mobile app');
      fake.fire(ChatEvents.devicePairAccepted, const DevicePairAcceptedPayload(pairingId: 'p1'));
      fake.fire(
        ChatEvents.devicePairStatusResult,
        const DevicePairStatusResultPayload(state: 'pending'),
      );
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(devices.view.linking?.phase, 'waiting');
      expect(imported, isNull);
    });
  });

  group('device registry', () {
    DeviceDto row(String id, {bool revoked = false, bool push = false}) => DeviceDto(
      deviceId: id,
      name: 'Device $id',
      kind: 'self',
      createdAt: 1,
      lastSeenAt: 2,
      expiresAt: null,
      revoked: revoked,
      pushEnabled: push,
      tokenSet: false,
      connected: false,
    );

    test('refresh requests the list and rows are adopted', () {
      devices.refresh();
      expect(fake.countOf(ChatEvents.deviceList), 1);
      fake.fire(
        ChatEvents.deviceListResult,
        DeviceListResultPayload(devices: <DeviceDto>[row('dev_a'), row('dev_b')]),
      );
      expect(devices.view.devices, hasLength(2));
      expect(devices.pushEnabled, isFalse);
    });

    test('revoking a row marks it revoked and drops our record if it is ours', () async {
      await LinkedDeviceStore.save(
        const LinkedDeviceRecord(
          deviceId: 'dev_a',
          username: 'alice',
          cert: '{}',
          sigPrivHex: '01',
        ),
      );
      fake.fire(
        ChatEvents.deviceListResult,
        DeviceListResultPayload(devices: <DeviceDto>[row('dev_a'), row('dev_b')]),
      );

      devices.revoke('dev_a');
      expect(
        (fake.payloadsOf(ChatEvents.deviceRevoke).single as DeviceRevokePayload).deviceId,
        'dev_a',
      );

      fake.fire(ChatEvents.deviceRevoked, const DeviceRevokePayload(deviceId: 'dev_a'));
      await waitFor(() => devices.view.devices.firstWhere((d) => d.deviceId == 'dev_a').revoked);
      expect(await LinkedDeviceStore.load(), isNull);
      expect(devices.view.devices[1].revoked, isFalse);
    });

    test('push toggle state comes from our own row', () {
      final self = DeviceIdentity.getDeviceId();
      fake.fire(
        ChatEvents.deviceListResult,
        DeviceListResultPayload(devices: <DeviceDto>[
          DeviceDto(
            deviceId: self,
            name: 'Mobile app',
            kind: 'self',
            createdAt: 1,
            lastSeenAt: 2,
            expiresAt: null,
            revoked: false,
            pushEnabled: true,
            tokenSet: true,
            connected: true,
          ),
        ]),
      );
      expect(devices.pushEnabled, isTrue);
    });

    test('a linked install reads push state from its cert-derived row', () async {
      await LinkedDeviceStore.save(
        const LinkedDeviceRecord(
          deviceId: 'dev_linked_phone',
          username: 'alice',
          cert: '{}',
          sigPrivHex: '01',
        ),
      );
      // Rebuild so the constructor picks up the stored linked id.
      devices.dispose();
      devices = build();
      await waitFor(() => devices.selfDeviceId == 'dev_linked_phone');

      fake.fire(
        ChatEvents.deviceListResult,
        DeviceListResultPayload(devices: <DeviceDto>[
          const DeviceDto(
            deviceId: 'dev_linked_phone',
            name: 'Phone',
            kind: 'linked',
            createdAt: 1,
            lastSeenAt: 2,
            expiresAt: null,
            revoked: false,
            pushEnabled: true,
            tokenSet: true,
            connected: true,
          ),
        ]),
      );
      expect(devices.pushEnabled, isTrue);
    });

    test('login success outside a pairing flow still refreshes the list', () {
      final before = fake.countOf(ChatEvents.deviceList);
      fake.fire(
        ChatEvents.deviceLoginSuccess,
        const DeviceLoginSuccessPayload(
          userId: 'u-alice',
          username: 'alice',
          deviceId: 'dev_boot',
        ),
      );
      expect(fake.countOf(ChatEvents.deviceList), greaterThan(before));
      expect(devices.view.linking, isNull);
    });
  });

  group('login errors', () {
    test('revoked clears the linked record and reports the reason', () async {
      await LinkedDeviceStore.save(
        const LinkedDeviceRecord(
          deviceId: 'dev_a',
          username: 'alice',
          cert: '{}',
          sigPrivHex: '01',
        ),
      );
      fake.fire(
        ChatEvents.deviceLoginError,
        const DeviceLoginErrorPayload(reason: 'revoked'),
      );
      await waitFor(() => loginErrors.isNotEmpty);
      expect(loginErrors.single, 'revoked');
      // The record is dropped asynchronously (unawaited clear()).
      for (var i = 0; i < 100 && await LinkedDeviceStore.load() != null; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(await LinkedDeviceStore.load(), isNull);
      expect(
        deviceLoginErrorText('revoked'),
        'This device was revoked or has expired. Link it again.',
      );
    });

    test('rate limiting maps to a user-facing wait message', () {
      expect(
        deviceLoginErrorText('rate_limited'),
        'Too many attempts. Please wait a moment and try again.',
      );
      expect(deviceLoginErrorText('unknown'), 'This device could not be verified. Link it again.');
    });
  });

  group('push wiring', () {
    test('register and toggle emit their events; errors surface a notice', () {
      devices.setPushSupported(true);
      expect(devices.pushSupported, isTrue);

      devices.registerPushToken('tok-1');
      final reg = fake.payloadsOf(ChatEvents.pushRegister).single as PushRegisterPayload;
      expect(reg.token, 'tok-1');
      expect(reg.platform, 'fcm');

      devices.setPushEnabled(true);
      expect(
        (fake.payloadsOf(ChatEvents.pushSet).single as PushSetPayload).enabled,
        isTrue,
      );

      fake.fire(ChatEvents.pushResult, const PushResultPayload(ok: false, error: 'device_required'));
      expect(notices.single, 'Push is unavailable until this device signs in again.');
      // A successful result refreshes the list so the toggle re-reads.
      devices.setPushSupported(false);
      fake.fire(ChatEvents.pushResult, const PushResultPayload(ok: true));
      expect(fake.countOf(ChatEvents.deviceList), greaterThanOrEqualTo(1));
    });
  });

  group('ChatController wiring', () {
    late ChatController controller;
    late FakePushBridge bridge;

    setUp(() {
      bridge = FakePushBridge();
      controller = ChatController(
        socket: fake,
        pushBridge: bridge,
        errorClearDelay: const Duration(days: 1),
        sharedKeyTimeoutMs: 50,
      );
    });

    tearDown(() {
      controller.dispose();
      bridge.dispose();
    });

    test('a capable bridge exposes the push toggle from construction', () {
      // Regression: setPushSupported was never called in production, so the
      // toggle in the devices sheet stayed hidden even on FCM builds.
      expect(bridge.capable, isTrue);
      expect(controller.pushSupported, isTrue);
    });

    test('auth payloads carry the stable deviceId and device name', () {
      controller.login('alice', 'pw');
      final login = fake.payloadsOf(ChatEvents.userLogin).single as LoginPayload;
      expect(login.deviceId, DeviceIdentity.getDeviceId());
      expect(login.name, DeviceIdentity.deviceName);

      controller.joinAsGuest('guesty');
      final join = fake.payloadsOf(ChatEvents.userJoin).last as UserJoinPayload;
      expect(join.deviceId, DeviceIdentity.getDeviceId());
      expect(join.name, DeviceIdentity.deviceName);

      controller.register('newbie', 'pw');
      final reg = fake.payloadsOf(ChatEvents.userRegister).last as RegisterPayload;
      expect(reg.deviceId, DeviceIdentity.getDeviceId());
      expect(reg.name, DeviceIdentity.deviceName);
    });

    test('a stored linked record re-authenticates on connect', () async {
      final signKey = generateDeviceSigningKey();
      await LinkedDeviceStore.save(
        LinkedDeviceRecord(
          deviceId: 'dev_linked',
          username: 'alice',
          cert: '{}',
          sigPrivHex: exportDeviceSigningScalar(signKey),
        ),
      );

      fake.fire(ChatEvents.connect);
      await waitFor(() => fake.countOf(ChatEvents.deviceLogin) == 1);
      final login = fake.payloadsOf(ChatEvents.deviceLogin).single as DeviceLoginPayload;
      expect(login.deviceId, 'dev_linked');
      expect(
        verifyDeviceSignature(
          signKey.publicKeyB64,
          deviceLoginMessage(login.deviceId, login.ts),
          login.sig,
        ),
        isTrue,
      );
    });

    test('login success registers the push token when capable', () async {
      fake.fire(
        ChatEvents.loginSuccess,
        const AuthSuccess(kind: 'login_success', userId: 'u-alice', username: 'alice'),
      );
      await waitFor(() => fake.countOf(ChatEvents.pushRegister) == 1);
      final reg = fake.payloadsOf(ChatEvents.pushRegister).single as PushRegisterPayload;
      expect(reg.token, 'fcm-token-1');
      expect(bridge.permissionCalls, 0); // passive registration, no prompt
    });

    test('an incapable bridge never registers a token', () async {
      bridge.dispose();
      bridge = FakePushBridge(capable: false);
      controller.dispose();
      controller = ChatController(
        socket: fake,
        pushBridge: bridge,
        errorClearDelay: const Duration(days: 1),
        sharedKeyTimeoutMs: 50,
      );
      fake.fire(
        ChatEvents.loginSuccess,
        const AuthSuccess(kind: 'login_success', userId: 'u-alice', username: 'alice'),
      );
      await Future<void>.delayed(const Duration(milliseconds: 30));
      expect(fake.countOf(ChatEvents.pushRegister), 0);
      expect(controller.pushSupported, isFalse);
      await controller.setPushEnabled(true); // no-op without capability
      expect(fake.countOf(ChatEvents.pushSet), 0);
    });

    test('revoking this device logs out with an error', () async {
      fake.fire(
        ChatEvents.loginSuccess,
        const AuthSuccess(kind: 'login_success', userId: 'u-alice', username: 'alice'),
      );
      await waitFor(() => fake.countOf(ChatEvents.deviceList) >= 1);

      fake.fire(ChatEvents.deviceRevoked, DeviceRevokePayload(deviceId: DeviceIdentity.getDeviceId()));
      await waitFor(() => controller.error != null);
      expect(controller.error, contains('revoked'));
      // logout() ran: the socket was dropped and the session cleared.
      await waitFor(() => fake.disconnectCalled);
      expect(controller.me, isNull);
    });

    test('setPushEnabled requests permission, registers and toggles', () async {
      await controller.setPushEnabled(true);
      expect(bridge.permissionCalls, 1);
      expect(fake.countOf(ChatEvents.pushRegister), 1);
      expect(
        (fake.payloadsOf(ChatEvents.pushSet).single as PushSetPayload).enabled,
        isTrue,
      );
    });
  });
}
