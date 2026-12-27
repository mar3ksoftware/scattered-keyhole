// Item 13 — call UI coverage: the call entry sheet with redial, the in-call
// chat sheet, the 1:1 hand/share controls and peer badges, the group control
// bar with hand/share badges, and the Audio-tab device pickers.
//
// Media is faked; mesh tests leave the call before the end because the
// speaker sampler runs a periodic timer while the call is live.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';

import 'call_test_support.dart';
import 'ui_test_support.dart';

void main() {
  late FakeSocketService fake;
  late List<FakeCallTransport> transports;
  late ChatController controller;

  FakeCallTransport makeTransport() {
    final display = FakeMediaStream(id: 'display');
    display.tracks.add(FakeMediaStreamTrack(kind: 'video'));
    final local = FakeMediaStream(id: 'local');
    local.tracks.add(FakeMediaStreamTrack(kind: 'audio'));
    local.tracks.add(FakeMediaStreamTrack(kind: 'video'));
    final transport = FakeCallTransport()
      ..displayStream = display
      ..cameraTrack = FakeMediaStreamTrack(kind: 'video')
      ..acquiredTrack = FakeMediaStreamTrack(kind: 'audio')
      ..localStream = local;
    transports.add(transport);
    return transport;
  }

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    fake = FakeSocketService();
    transports = <FakeCallTransport>[];
    controller = makeController(fake, callTransportFactory: makeTransport);
  });

  tearDown(() => controller.dispose());

  /// Pumps fake time until [condition] holds — widget tests run on the
  /// test binding's fake clock, so `Future.delayed` alone would never fire.
  Future<void> pumpUntil(
    WidgetTester tester,
    bool Function() condition, {
    Duration timeout = const Duration(seconds: 5),
  }) async {
    final deadline = DateTime.now().add(timeout);
    while (!condition()) {
      if (DateTime.now().isAfter(deadline)) {
        fail('Timed out waiting for condition');
      }
      await tester.pump(const Duration(milliseconds: 10));
    }
  }

  /// Shares a real pairwise key between the controller (signed in as `me`)
  /// and a peer session, as the exchange would run over the wire.
  Future<void> establishWith(WidgetTester tester, String username) async {
    final peer = E2eeSession();
    final peerPublicKey = await peer.getPublicKey();
    fake.fire(
      ChatEvents.e2eePublicKey,
      E2eePublicKeyRelay(
        from: 'u-$username',
        fromUsername: username,
        publicKey: peerPublicKey,
      ),
    );
    await pumpUntil(tester, () => controller.e2ee.hasSharedKey(username));
    final myPublicKey = await controller.e2ee.getPublicKey();
    await peer.deriveSharedSecret('me', myPublicKey);
  }

  Future<void> openDm(WidgetTester tester) async {
    usePhoneSize(tester);
    await pumpApp(tester, controller);
    signIn(fake);
    setUsers(fake, <UserInfo>[aliceInfo, bobInfo]);
    await tester.pumpAndSettle();
    await tester.tap(find.text('alice'));
    await tester.pumpAndSettle();
  }

  /// Dials alice from the header and completes the handshake.
  Future<void> dialAlice(WidgetTester tester) async {
    await tester.tap(find.byKey(const Key('start-call')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('call-entry-dial')));
    await tester.pumpAndSettle();
    fake.fire(
      ChatEvents.callAnswer,
      const CallAnswerRelay(
        from: 'u-alice',
        fromUsername: 'alice',
        sdp: 'remote-answer',
      ),
    );
    await tester.pumpAndSettle();
    expect(controller.callState, CallState.connected);
  }

  GroupInfo teamGroup({List<String> members = const <String>['alice', 'bob', 'me']}) {
    return GroupInfo(
      groupId: 'g-team',
      name: 'Team',
      members: [
        for (final username in members)
          GroupMember(
            userId: 'u-$username',
            username: username,
            isAdmin: username == 'me',
          ),
      ],
      createdBy: 'me',
      createdAt: 1000,
    );
  }

  Future<void> openGroup(WidgetTester tester) async {
    usePhoneSize(tester);
    await pumpApp(tester, controller);
    signIn(fake);
    setUsers(fake, <UserInfo>[aliceInfo, bobInfo]);
    setGroups(fake, <GroupInfo>[teamGroup()]);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Groups (1)'));
    await tester.pump();
    await tester.tap(find.text('Team'));
    await tester.pumpAndSettle();
  }

  /// Joins the mesh room and activates it with alice in the roster.
  Future<void> startActiveGroupCall(WidgetTester tester) async {
    await tester.tap(find.byKey(const Key('start-group-call')));
    await tester.pumpAndSettle();
    fake.fire(
      ChatEvents.groupCallRoster,
      const GroupCallRosterPayload(
        groupId: 'g-team',
        peers: <GroupCallPeer>[
          GroupCallPeer(userId: 'u-alice', username: 'alice'),
        ],
      ),
    );
    await tester.pumpAndSettle();
    expect(controller.groupCallState, GroupCallState.active);
  }

  // ── Call entry sheet ────────────────────────────────────────────────────

  testWidgets('the call entry sheet shows the peer and the redial list',
      (tester) async {
    await openDm(tester);
    await dialAlice(tester);

    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();

    // The header button reopens the entry sheet with the recent call listed.
    await tester.tap(find.byKey(const Key('start-call')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('call-entry-title')), findsOneWidget);
    expect(find.byKey(const Key('call-entry-dial')), findsOneWidget);
    expect(find.text('Call alice'), findsWidgets);
    expect(find.byKey(const Key('recent-calls-label')), findsOneWidget);
    expect(find.byKey(const Key('recent-call-alice')), findsOneWidget);

    // Dial again and hang up so the test ends with no live call.
    await tester.tap(find.byKey(const Key('call-entry-dial')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();
    expect(controller.callState, CallState.idle);
  });

  // ── In-call chat sheet ──────────────────────────────────────────────────

  testWidgets('the 1:1 chat sheet sends an encrypted message and renders it',
      (tester) async {
    await openDm(tester);
    await establishWith(tester, 'alice');
    await dialAlice(tester);

    await tester.tap(find.byKey(const Key('call-chat')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('call-chat-title')), findsOneWidget);
    expect(find.byKey(const Key('call-chat-input')), findsOneWidget);
    expect(
      find.widgetWithText(TextField, 'Message the call…'),
      findsOneWidget,
    );

    await tester.enterText(
      find.byKey(const Key('call-chat-input')),
      'on the way',
    );
    await tester.tap(find.byKey(const Key('call-chat-send')));
    await tester.pumpAndSettle();

    final payload =
        fake.payloadsOf(ChatEvents.callChat).single as CallChatPayload;
    expect(payload.to, 'alice');
    expect(find.byKey(const Key('call-chat-message-0')), findsOneWidget);
    expect(find.text('on the way'), findsOneWidget);

    await tester.tap(find.byKey(const Key('call-chat-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('call-chat-input')), findsNothing);

    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();
    expect(controller.callState, CallState.idle);
  });

  // ── 1:1 hand, share and peer badges ─────────────────────────────────────

  testWidgets('the 1:1 hand toggle emits and applies the server echo',
      (tester) async {
    await openDm(tester);
    await dialAlice(tester);

    await tester.tap(find.byKey(const Key('call-hand-toggle')));
    await tester.pumpAndSettle();

    final payload =
        fake.payloadsOf(ChatEvents.callHand).single as CallHandPayload;
    expect(payload.to, 'alice');
    expect(payload.raised, isTrue);
    // Emit-only: the label flips once the echo lands.
    expect(find.text('Raise hand'), findsOneWidget);

    fake.fire(
      ChatEvents.callHand,
      const CallHandRelay(from: 'u-me', fromUsername: 'me', raised: true),
    );
    await tester.pumpAndSettle();
    expect(find.text('Hand raised'), findsOneWidget);

    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();
  });

  testWidgets('the 1:1 share toggle swaps the screen in and announces it',
      (tester) async {
    await openDm(tester);
    await dialAlice(tester);

    await tester.tap(find.byKey(const Key('call-share-toggle')));
    await tester.pumpAndSettle();

    expect(controller.callSharing, isTrue);
    expect(find.text('Stop sharing'), findsOneWidget);
    expect(transports.single.lastSentShareState, isTrue);

    await tester.tap(find.byKey(const Key('call-share-toggle')));
    await tester.pumpAndSettle();

    expect(controller.callSharing, isFalse);
    expect(find.text('Share screen'), findsOneWidget);
    expect(transports.single.lastSentShareState, isFalse);

    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();
  });

  testWidgets('peer hand and share badges follow the relays', (tester) async {
    await openDm(tester);
    await dialAlice(tester);

    expect(find.byKey(const Key('call-peer-hand')), findsNothing);
    expect(find.byKey(const Key('call-peer-sharing')), findsNothing);

    fake.fire(
      ChatEvents.callHand,
      const CallHandRelay(
        from: 'u-alice',
        fromUsername: 'alice',
        raised: true,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('call-peer-hand')), findsOneWidget);

    transports.single.emitShareState(true);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('call-peer-sharing')), findsOneWidget);
    expect(find.text('alice is sharing'), findsOneWidget);

    transports.single.emitShareState(false);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('call-peer-sharing')), findsNothing);

    await tester.tap(find.byKey(const Key('end-call')));
    await tester.pumpAndSettle();
  });

  // ── Group control bar ───────────────────────────────────────────────────

  testWidgets('the group control bar drives mute, camera, hand, share and chat',
      (tester) async {
    await openGroup(tester);
    await startActiveGroupCall(tester);

    await tester.tap(find.byKey(const Key('group-mute-toggle')));
    await tester.pumpAndSettle();
    expect(controller.callMuted, isTrue);

    await tester.tap(find.byKey(const Key('group-camera-toggle')));
    await tester.pumpAndSettle();
    expect(controller.callVideoOff, isTrue);

    await tester.tap(find.byKey(const Key('group-hand-toggle')));
    await tester.pumpAndSettle();
    final handPayload = fake.payloadsOf(ChatEvents.groupCallHand).single
        as GroupCallHandPayload;
    expect(handPayload.groupId, 'g-team');
    expect(handPayload.raised, isTrue);
    // Own echo flips the control to its raised state.
    fake.fire(
      ChatEvents.groupCallHand,
      const GroupCallHandRelay(
        groupId: 'g-team',
        from: 'u-me',
        fromUsername: 'me',
        raised: true,
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('group-share-toggle')));
    await tester.pumpAndSettle();
    expect(controller.groupCallSharing, isTrue);

    await tester.tap(find.byKey(const Key('group-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('call-chat-title')), findsOneWidget);
    expect(find.byKey(const Key('call-chat-input')), findsOneWidget);
    await tester.tap(find.byKey(const Key('call-chat-close')));
    await tester.pumpAndSettle();

    // Leave before the test ends: the mesh speaker sampler keeps ticking.
    await tester.tap(find.byKey(const Key('leave-group-call-overlay')));
    await tester.pumpAndSettle();
    expect(controller.groupCallState, GroupCallState.idle);
  });

  testWidgets('group hand and share badges appear on the participant tile',
      (tester) async {
    await openGroup(tester);
    await startActiveGroupCall(tester);

    expect(find.byKey(const Key('group-hand-u-alice')), findsNothing);
    expect(find.byKey(const Key('group-sharing-u-alice')), findsNothing);

    fake.fire(
      ChatEvents.groupCallHandState,
      const GroupCallHandStatePayload(
        groupId: 'g-team',
        hands: <String, bool>{'u-alice': true},
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('group-hand-u-alice')), findsOneWidget);

    // The peer's sk-share channel drives the sharing badge.
    fake.fire(
      ChatEvents.groupCallJoined,
      const GroupCallJoinedPayload(
        groupId: 'g-team',
        from: 'u-alice',
        fromUsername: 'alice',
      ),
    );
    await tester.pumpAndSettle();
    final aliceTransport = controller.groupCallTransportFor('u-alice')!
        as FakeCallTransport;
    aliceTransport.emitShareState(true);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('group-sharing-u-alice')), findsOneWidget);
    expect(find.text('alice is sharing'), findsOneWidget);

    await tester.tap(find.byKey(const Key('leave-group-call-overlay')));
    await tester.pumpAndSettle();
    expect(controller.groupCallState, GroupCallState.idle);
  });

  // ── Audio-tab device pickers ────────────────────────────────────────────

  testWidgets('the Audio tab exposes the microphone and camera pickers',
      (tester) async {
    // Enumeration runs over the flutter_webrtc method channel; fake two
    // devices so the pickers can drive a real setInputDevice round-trip.
    const channel = MethodChannel('FlutterWebRTC.Method');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      channel,
      (call) async {
        if (call.method == 'initialize') return null;
        if (call.method == 'getSources') {
          return <String, dynamic>{
            'sources': <Map<String, dynamic>>[
              <String, dynamic>{
                'deviceId': 'mic-1',
                'groupId': 'g1',
                'kind': 'audioinput',
                'label': 'Studio Mic',
              },
              <String, dynamic>{
                'deviceId': 'cam-1',
                'groupId': 'g1',
                'kind': 'videoinput',
                'label': 'Front Cam',
              },
            ],
          };
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );

    usePhoneSize(tester);
    await pumpApp(tester, controller);
    signIn(fake);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-settings')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Audio'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('microphone-picker')), findsOneWidget);
    expect(find.byKey(const Key('camera-picker')), findsOneWidget);
    expect(find.text('Microphone'), findsOneWidget);
    expect(find.text('Camera'), findsOneWidget);
    expect(find.text('Audio devices'), findsOneWidget);
    // Defaults show before enumeration lands.
    expect(find.text('System default'), findsWidgets);

    await tester.pumpAndSettle(); // device list arrives over the channel

    await tester.tap(find.byKey(const Key('microphone-picker')));
    await tester.pumpAndSettle();
    // The button keeps sizing copies of every item; the menu copy is last.
    // warnIfMissed: the hit-test heuristic misreads the menu's animated
    // overlay layers — the mic-1 assertion below proves the tap landed.
    await tester.tap(
      find.widgetWithText(DropdownMenuItem<String?>, 'Studio Mic').last,
      warnIfMissed: false,
    );
    await tester.pumpAndSettle();
    expect(controller.audioSettings.inputDeviceId, 'mic-1');

    await tester.tap(find.byKey(const Key('camera-picker')));
    await tester.pumpAndSettle();
    await tester.tap(
      find.widgetWithText(DropdownMenuItem<String?>, 'Front Cam').last,
      warnIfMissed: false,
    ); // cam-1 assertion below proves the tap landed
    await tester.pumpAndSettle();
    expect(controller.audioSettings.cameraDeviceId, 'cam-1');
  });
}
