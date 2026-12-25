// Item 13 — call parity controller coverage: device hot-swap, in-call chat,
// raise-hand, redial, screen share, the speaker ring and the SFU key sync.
//
// Each session gets its own FakeSocketService so relays can be delivered to
// exactly one participant, the way the server fans them out. Mesh tests leave
// the call before the end (the speaker poller runs a periodic timer).

import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/calls/sfu_e2ee.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/audio_settings.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:scattered_keyhole/src/calls/sfu_transport.dart';

import 'call_test_support.dart';
import 'chat_controller_test.dart' show FakeSocketService, waitFor;
import 'sfu_test_support.dart';

void main() {
  // flutter_webrtc's log listener touches ServicesBinding on first use;
  // without a binding the stray async error fails the first test only.
  TestWidgetsFlutterBinding.ensureInitialized();

  late FakeSocketService f1; // alice's socket
  late FakeSocketService f2; // bob's socket
  late FakeSocketService f3; // carol's socket
  late ChatController s1;
  late ChatController s2;
  late ChatController s3;
  late List<FakeCallTransport> transports;
  late List<FakeSfuTransport> sfus;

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
    // Prefs load at construction; back them with the in-memory store.
    SharedPreferences.setMockInitialValues(<String, Object>{});
    transports = <FakeCallTransport>[];
    sfus = <FakeSfuTransport>[];
    f1 = FakeSocketService();
    f2 = FakeSocketService();
    f3 = FakeSocketService();

    ChatController build(FakeSocketService socket) => ChatController(
          socket: socket,
          e2ee: E2eeSession(),
          errorClearDelay: const Duration(days: 1),
          sharedKeyTimeoutMs: 50,
          callTransportFactory: makeTransport,
          sfuTransportFactory: () {
            final sfu = FakeSfuTransport();
            sfus.add(sfu);
            return sfu;
          },
        );

    s1 = build(f1);
    s2 = build(f2);
    s3 = build(f3);
  });

  tearDown(() {
    s1.dispose();
    s2.dispose();
    s3.dispose();
  });

  void signIn(FakeSocketService socket, String userId, String username) {
    socket.fire(
      ChatEvents.loginSuccess,
      AuthSuccess(kind: 'login_success', userId: userId, username: username),
    );
  }

  void signInAll() {
    signIn(f1, 'u-alice', 'alice');
    signIn(f2, 'u-bob', 'bob');
    signIn(f3, 'u-carol', 'carol');
  }

  GroupInfo groupInfo({String topology = CallTopology.mesh}) => GroupInfo(
        groupId: 'g1',
        name: 'Gang',
        members: const <GroupMember>[
          GroupMember(userId: 'u-alice', username: 'alice', isAdmin: true),
          GroupMember(userId: 'u-bob', username: 'bob', isAdmin: false),
          GroupMember(userId: 'u-carol', username: 'carol', isAdmin: false),
        ],
        createdBy: 'alice',
        createdAt: 1,
        topology: topology,
      );

  /// Establishes the pairwise key between [host] (on [socket]) and [peer],
  /// exactly as the key exchange would run over the wire.
  Future<void> establish(
    FakeSocketService socket,
    ChatController host,
    E2eeSession peer,
    String peerName,
    String hostName,
  ) async {
    final peerPublicKey = await peer.getPublicKey();
    socket.fire(
      ChatEvents.e2eePublicKey,
      E2eePublicKeyRelay(
        from: 'u-$peerName',
        fromUsername: peerName,
        publicKey: peerPublicKey,
      ),
    );
    await waitFor(() => host.e2ee.hasSharedKey(peerName));
    final hostPublicKey = await host.e2ee.getPublicKey();
    await peer.deriveSharedSecret(hostName, hostPublicKey);
  }

  Future<void> establishGroupKeys() async {
    await establish(f1, s1, s2.e2ee, 'bob', 'alice');
    await establish(f1, s1, s3.e2ee, 'carol', 'alice');
    await establish(f2, s2, s3.e2ee, 'carol', 'bob');
  }

  /// alice calls bob; bob's side answers so both reach `connected`.
  Future<void> start1v1() async {
    await s1.startCall('bob');
    f1.fire(
      ChatEvents.callAnswer,
      const CallAnswerRelay(
        from: 'u-bob',
        fromUsername: 'bob',
        sdp: 'remote-answer',
      ),
    );
    await pumpEventQueue();
    expect(s1.callState, CallState.connected);
  }

  Future<void> bobAccepts() async {
    f2.fire(
      ChatEvents.callOffer,
      const CallOfferRelay(
        from: 'u-alice',
        fromUsername: 'alice',
        sdp: 'remote-offer',
      ),
    );
    await s2.acceptCall();
    await pumpEventQueue();
    expect(s2.callState, CallState.connected);
  }

  Future<void> joinMesh(
    ChatController controller,
    FakeSocketService socket, {
    List<GroupCallPeer> peers = const <GroupCallPeer>[],
  }) async {
    socket.fire(ChatEvents.activeGroups, <GroupInfo>[groupInfo()]);
    await controller.joinGroupCall('g1');
    socket.fire(
      ChatEvents.groupCallRoster,
      GroupCallRosterPayload(groupId: 'g1', peers: peers),
    );
    await pumpEventQueue();
    expect(controller.groupCallState, GroupCallState.active);
  }

  Future<void> joinAllMesh() async {
    await joinMesh(
      s1,
      f1,
      peers: const <GroupCallPeer>[
        GroupCallPeer(userId: 'u-bob', username: 'bob'),
        GroupCallPeer(userId: 'u-carol', username: 'carol'),
      ],
    );
    await joinMesh(
      s2,
      f2,
      peers: const <GroupCallPeer>[
        GroupCallPeer(userId: 'u-alice', username: 'alice'),
        GroupCallPeer(userId: 'u-carol', username: 'carol'),
      ],
    );
    await joinMesh(
      s3,
      f3,
      peers: const <GroupCallPeer>[
        GroupCallPeer(userId: 'u-alice', username: 'alice'),
        GroupCallPeer(userId: 'u-bob', username: 'bob'),
      ],
    );
  }

  Future<void> joinSfu(ChatController controller, FakeSocketService socket) async {
    socket.fire(
      ChatEvents.activeGroups,
      <GroupInfo>[groupInfo(topology: CallTopology.sfu)],
    );
    await controller.joinGroupCall('g1');
    socket.fire(
      ChatEvents.groupCallSfuCredentials,
      const SfuCredentialsPayload(
        groupId: 'g1',
        url: 'wss://sfu.test',
        token: 'tok',
      ),
    );
    await pumpEventQueue();
    expect(controller.groupCallState, GroupCallState.active);
  }

  void leaveAll() {
    s1.leaveGroupCall();
    s2.leaveGroupCall();
    s3.leaveGroupCall();
  }

  // ── Device hot-swap ─────────────────────────────────────────────────────

  group('device selection', () {
    test('setInputDevice persists and hot-swaps a live mesh microphone',
        () async {
      signInAll();
      await start1v1();
      final transport = (s1.callTransport! as FakeCallTransport);
      final before =
          transport.localStream!.getAudioTracks().single as FakeMediaStreamTrack;

      final ok = await s1.setInputDevice('audio', 'mic-2');

      expect(ok, isTrue);
      expect(s1.audioSettings.inputDeviceId, 'mic-2');
      final prefs = await SharedPreferences.getInstance();
      expect(
        prefs.getString(AudioSettingsStore.prefKey),
        contains('mic-2'),
      );
      expect(transport.log, contains('acquireInputTrack:audio:mic-2'));
      expect(transport.log, contains('replaceAudioTrack'));
      expect(before.stopped, isTrue, reason: 'the displaced track is released');
      expect(
        transport.localStream!.getAudioTracks().single,
        same(transport.acquiredTrack),
      );
      s1.endCall();
    });

    test('a camera swap is refused while the screen share owns the sender',
        () async {
      signInAll();
      await start1v1();
      await s1.startCallShare();
      final transport = (s1.callTransport! as FakeCallTransport);

      final ok = await s1.setInputDevice('video', 'cam-2');

      expect(ok, isFalse);
      expect(s1.callSharing, isTrue);
      expect(
        transport.log,
        isNot(contains('acquireInputTrack:video:cam-2')),
      );
      // The choice is still saved — it applies at the next capture.
      expect(s1.audioSettings.cameraDeviceId, 'cam-2');
      s1.endCall();
    });

    test('a device swap on an SFU call routes through the room transport',
        () async {
      signInAll();
      await joinSfu(s1, f1);

      final ok = await s1.setInputDevice('audio', 'mic-9');

      expect(ok, isTrue);
      expect(s1.audioSettings.inputDeviceId, 'mic-9');
      expect(sfus.single.lastInputDevice, 'audio:mic-9');
      s1.leaveGroupCall();
    });

    test('a denied device swap keeps the current track live', () async {
      signInAll();
      await start1v1();
      final transport = (s1.callTransport! as FakeCallTransport);
      final before =
          transport.localStream!.getAudioTracks().single as FakeMediaStreamTrack;
      transport.denyInputAcquire = true;

      final ok = await s1.setInputDevice('audio', 'mic-x');

      expect(ok, isFalse);
      expect(transport.log, contains('acquireInputTrack:audio:mic-x'));
      expect(transport.log, isNot(contains('replaceAudioTrack')));
      expect(before.stopped, isFalse);
      expect(transport.localStream!.getAudioTracks().single, same(before));
      // Saved for the next capture even though the live swap failed.
      expect(s1.audioSettings.inputDeviceId, 'mic-x');
      s1.endCall();
    });
  });

  // ── In-call chat ────────────────────────────────────────────────────────

  group('call chat', () {
    test('call chat encrypts to the peer, appends locally and skips echoes',
        () async {
      signInAll();
      await establish(f1, s1, s2.e2ee, 'bob', 'alice');
      await start1v1();
      await bobAccepts();

      final sent = await s1.sendCallChat('hello');
      expect(sent, isTrue);
      expect(s1.callChat, hasLength(1));
      expect(s1.callChat.single.text, 'hello');
      expect(s1.callChat.single.self, isTrue);
      final payload =
          f1.payloadsOf(ChatEvents.callChat).single as CallChatPayload;
      expect(payload.to, 'bob');

      // Bob decrypts the pairwise entry sent by alice.
      f2.fire(
        ChatEvents.callChat,
        CallChatRelay(
          from: 'u-alice',
          fromUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          at: 1,
        ),
      );
      await waitFor(() => s2.callChat.length == 1);
      expect(s2.callChat.single.text, 'hello');
      expect(s2.callChat.single.self, isFalse);

      // The server's echo back to alice is skipped, not re-rendered.
      f1.fire(
        ChatEvents.callChat,
        CallChatRelay(
          from: 'u-alice',
          fromUsername: 'alice',
          ciphertext: payload.ciphertext,
          iv: payload.iv,
          at: 1,
        ),
      );
      await pumpEventQueue();
      expect(s1.callChat, hasLength(1));

      // Bob's reply renders as the second entry on alice's side.
      final replied = await s2.sendCallChat('hi alice');
      expect(replied, isTrue);
      final bobPayload =
          f2.payloadsOf(ChatEvents.callChat).single as CallChatPayload;
      f1.fire(
        ChatEvents.callChat,
        CallChatRelay(
          from: 'u-bob',
          fromUsername: 'bob',
          ciphertext: bobPayload.ciphertext,
          iv: bobPayload.iv,
          at: 2,
        ),
      );
      await waitFor(() => s1.callChat.length == 2);
      expect(s1.callChat.last.text, 'hi alice');
      expect(s1.callChat.last.self, isFalse);

      s1.endCall();
      s2.endCall();
    });

    test('group call chat fans out per member and renders on every side',
        () async {
      signInAll();
      await establishGroupKeys();
      await joinAllMesh();

      final sent = await s1.sendGroupCallChat('hi all');
      expect(sent, isTrue);
      expect(s1.groupCallChat, hasLength(1));
      expect(s1.groupCallChat.single.self, isTrue);
      final payload = f1.payloadsOf(ChatEvents.groupCallChat).single
          as GroupCallChatPayload;
      expect(payload.groupId, 'g1');
      final tos = <String>{for (final e in payload.ciphertexts) e.to};
      expect(
        tos,
        <String>{'alice', 'bob', 'carol'},
        reason: 'one entry per member, ours included so the echo decrypts',
      );

      final relay = GroupCallChatRelay(
        groupId: 'g1',
        from: 'u-alice',
        fromUsername: 'alice',
        ciphertexts: payload.ciphertexts,
        at: 1,
      );
      f2.fire(ChatEvents.groupCallChat, relay);
      f3.fire(ChatEvents.groupCallChat, relay);
      await waitFor(() => s2.groupCallChat.length == 1);
      await waitFor(() => s3.groupCallChat.length == 1);
      expect(s2.groupCallChat.single.text, 'hi all');
      expect(s2.groupCallChat.single.self, isFalse);
      expect(s3.groupCallChat.single.text, 'hi all');

      // alice's own echo is skipped — the local append already rendered it.
      f1.fire(ChatEvents.groupCallChat, relay);
      await pumpEventQueue();
      expect(s1.groupCallChat, hasLength(1));

      leaveAll();
    });
  });

  // ── Raise-hand ──────────────────────────────────────────────────────────

  group('raise-hand', () {
    test('1:1 hand emits only and applies the server echo', () async {
      signInAll();
      await start1v1();

      s1.toggleCallHand();

      final payload =
          f1.payloadsOf(ChatEvents.callHand).single as CallHandPayload;
      expect(payload.to, 'bob');
      expect(payload.raised, isTrue);
      expect(s1.callHand.self, isFalse, reason: 'the echo is the source');

      f1.fire(
        ChatEvents.callHand,
        const CallHandRelay(
          from: 'u-alice',
          fromUsername: 'alice',
          raised: true,
        ),
      );
      await waitFor(() => s1.callHand.self);
      expect(s1.callHand.peer, isFalse);

      f1.fire(
        ChatEvents.callHand,
        const CallHandRelay(from: 'u-bob', fromUsername: 'bob', raised: true),
      );
      await waitFor(() => s1.callHand.peer);

      s1.toggleCallHand();
      final second =
          f1.payloadsOf(ChatEvents.callHand).last as CallHandPayload;
      expect(second.raised, isFalse);
      f1.fire(
        ChatEvents.callHand,
        const CallHandRelay(from: 'u-bob', fromUsername: 'bob', raised: false),
      );
      await waitFor(() => !s1.callHand.peer);
      expect(s1.callHand.self, isTrue);

      s1.endCall();
    });

    test('group hand applies the relay for ourselves and for peers',
        () async {
      signInAll();
      await joinAllMesh();

      s1.toggleGroupHand();

      final payload = f1.payloadsOf(ChatEvents.groupCallHand).single
          as GroupCallHandPayload;
      expect(payload.groupId, 'g1');
      expect(payload.raised, isTrue);
      expect(s1.groupCallHands, isEmpty, reason: 'apply only via the relay');

      f1.fire(
        ChatEvents.groupCallHand,
        const GroupCallHandRelay(
          groupId: 'g1',
          from: 'u-alice',
          fromUsername: 'alice',
          raised: true,
        ),
      );
      await waitFor(() => s1.groupCallHands['u-alice'] == true);

      f1.fire(
        ChatEvents.groupCallHand,
        const GroupCallHandRelay(
          groupId: 'g1',
          from: 'u-bob',
          fromUsername: 'bob',
          raised: true,
        ),
      );
      await waitFor(() => s1.groupCallHands['u-bob'] == true);

      s1.toggleGroupHand();
      final second = f1.payloadsOf(ChatEvents.groupCallHand).last
          as GroupCallHandPayload;
      expect(second.raised, isFalse);
      f1.fire(
        ChatEvents.groupCallHand,
        const GroupCallHandRelay(
          groupId: 'g1',
          from: 'u-alice',
          fromUsername: 'alice',
          raised: false,
        ),
      );
      await waitFor(() => !s1.groupCallHands.containsKey('u-alice'));
      expect(s1.groupCallHands['u-bob'], isTrue);

      leaveAll();
    });

    test('group hand_state snapshot replaces the raised-hand map', () async {
      signInAll();
      await joinSfu(s1, f1);

      f1.fire(
        ChatEvents.groupCallHandState,
        const GroupCallHandStatePayload(
          groupId: 'g1',
          hands: <String, bool>{'u-bob': true, 'u-carol': true},
        ),
      );
      await waitFor(() => s1.groupCallHands.length == 2);
      expect(s1.groupCallHands['u-bob'], isTrue);
      expect(s1.groupCallHands['u-carol'], isTrue);
      expect(s1.groupCallHands.containsKey('u-alice'), isFalse);

      s1.leaveGroupCall();
    });
  });

  // ── Redial ──────────────────────────────────────────────────────────────

  group('redial', () {
    test('a connected call feeds the RAM-only list, wiped on logout',
        () async {
      signInAll();
      await start1v1();

      expect(
        <String>[for (final recent in s1.recentCalls) recent.peer],
        contains('bob'),
      );
      s1.endCall();
      expect(s1.callState, CallState.idle);

      s1.logout();
      expect(s1.recentCalls, isEmpty);
    });
  });

  // ── Screen share ────────────────────────────────────────────────────────

  group('screen share', () {
    test('startCallShare swaps the display track in and tells the peer',
        () async {
      signInAll();
      await start1v1();

      final started = await s1.startCallShare();

      expect(started, isTrue);
      expect(s1.callSharing, isTrue);
      final transport = (s1.callTransport! as FakeCallTransport);
      expect(transport.log, contains('getDisplayMedia'));
      expect(transport.log, contains('replaceVideoTrack'));
      expect(transport.log, contains('sendShareState:true'));
      expect(transport.lastSentShareState, isTrue);
      s1.endCall();
    });

    test('stopCallShare re-acquires the selected camera and re-tells the peer',
        () async {
      signInAll();
      // No live call yet: the choice is only persisted for the next capture.
      await s1.setInputDevice('video', 'cam-7');
      await start1v1();
      await s1.startCallShare();
      final transport = (s1.callTransport! as FakeCallTransport);
      transport.log.clear();

      await s1.stopCallShare();

      expect(s1.callSharing, isFalse);
      expect(
        transport.log,
        contains('acquireCamera:cam-7'),
        reason: 'decision 6 pins the re-acquire to the chosen camera',
      );
      expect(transport.log, contains('replaceVideoTrack'));
      expect(transport.log, contains('sendShareState:false'));
      expect(transport.lastSentShareState, isFalse);
      s1.endCall();
    });

    test('group share broadcasts over every peer channel and drives badges',
        () async {
      signInAll();
      await joinAllMesh();
      // Existing participants offer to the newcomers: one transport each.
      f1.fire(
        ChatEvents.groupCallJoined,
        const GroupCallJoinedPayload(
          groupId: 'g1',
          from: 'u-bob',
          fromUsername: 'bob',
        ),
      );
      f1.fire(
        ChatEvents.groupCallJoined,
        const GroupCallJoinedPayload(
          groupId: 'g1',
          from: 'u-carol',
          fromUsername: 'carol',
        ),
      );
      await pumpEventQueue();
      final bobTransport = s1.groupCallTransportFor('u-bob')! as FakeCallTransport;
      final carolTransport = s1.groupCallTransportFor('u-carol')! as FakeCallTransport;

      await s1.toggleGroupShare();

      expect(s1.groupCallSharing, isTrue);
      expect(bobTransport.log, contains('sendShareState:true'));
      expect(carolTransport.log, contains('sendShareState:true'));

      // A peer's badge arrives over its own sk-share channel.
      bobTransport.emitShareState(true);
      await waitFor(() => s1.groupCallPeerSharing['u-bob'] == true);
      expect(s1.groupCallPeerSharing['u-carol'], isNot(true));

      await s1.toggleGroupShare();
      expect(s1.groupCallSharing, isFalse);
      expect(bobTransport.lastSentShareState, isFalse);
      expect(carolTransport.lastSentShareState, isFalse);

      leaveAll();
    });

    test('the 1:1 peer share badge follows the sk-share channel', () async {
      signInAll();
      await start1v1();
      final transport = (s1.callTransport! as FakeCallTransport);

      transport.emitShareState(true);
      await waitFor(() => s1.callPeerSharing);
      expect(s1.callSharing, isFalse);

      transport.emitShareState(false);
      await waitFor(() => !s1.callPeerSharing);
      s1.endCall();
    });
  });

  // ── Active speaker ──────────────────────────────────────────────────────

  group('active speaker', () {
    test('SFU speaking events drive the active-speaker ring', () async {
      signInAll();
      await joinSfu(s1, f1);

      sfus.single.emitSpeaking('u-bob');
      await waitFor(() => s1.groupSpeakingUserId == 'u-bob');
      sfus.single.emitSpeaking('u-carol');
      await waitFor(() => s1.groupSpeakingUserId == 'u-carol');
      sfus.single.emitSpeaking(null);
      await waitFor(() => s1.groupSpeakingUserId == null);

      s1.leaveGroupCall();
    });
  });

  // ── SFU key sync ────────────────────────────────────────────────────────

  group('sfu key sync', () {
    test('min userId generates, fans out, and only smaller generators win',
        () async {
      signInAll();
      await establish(f1, s1, s2.e2ee, 'bob', 'alice');
      await joinSfu(s1, f1);
      sfus.single.setParticipants(const <SfuParticipant>[
        SfuParticipant(identity: 'u-bob', name: 'bob'),
      ]);
      // The membership change re-schedules the 400 ms debounce.
      await Future<void>.delayed(const Duration(milliseconds: 700));

      // u-alice is the smallest identity: it generates and re-fans to bob.
      expect(sfus.single.lastKey, isNotNull);
      expect(sfus.single.lastKey, hasLength(32));
      final sent = f1.payloadsOf(ChatEvents.groupCallKey).single
          as GroupCallKeyPayload;
      expect(sent.groupId, 'g1');
      expect(
        <String>[for (final e in sent.ciphertexts) e.to],
        <String>['bob'],
      );
      int setKeyCount() =>
          sfus.single.log.where((entry) => entry.startsWith('setKey')).length;
      expect(setKeyCount(), 1);

      // A larger generator is never adopted — convergence stays stable.
      final larger = encodeSfuKeyEnvelope(
        Uint8List.fromList(List<int>.filled(32, 7)),
        'zzz',
      );
      final largerCipher = await s2.e2ee.encrypt('alice', larger);
      f1.fire(
        ChatEvents.groupCallKey,
        GroupCallKeyRelay(
          groupId: 'g1',
          from: 'u-bob',
          fromUsername: 'bob',
          ciphertexts: <GroupCallCiphertextEntry>[
            GroupCallCiphertextEntry(
              to: 'alice',
              ciphertext: largerCipher.ciphertext,
              iv: largerCipher.iv,
            ),
          ],
          at: 2,
        ),
      );
      await pumpEventQueue();
      expect(setKeyCount(), 1, reason: 'zzz sorts after u-alice');

      // A strictly smaller generator is adopted and registered.
      final smaller = encodeSfuKeyEnvelope(
        Uint8List.fromList(List<int>.filled(32, 9)),
        'aaa',
      );
      final smallerCipher = await s2.e2ee.encrypt('alice', smaller);
      f1.fire(
        ChatEvents.groupCallKey,
        GroupCallKeyRelay(
          groupId: 'g1',
          from: 'u-bob',
          fromUsername: 'bob',
          ciphertexts: <GroupCallCiphertextEntry>[
            GroupCallCiphertextEntry(
              to: 'alice',
              ciphertext: smallerCipher.ciphertext,
              iv: smallerCipher.iv,
            ),
          ],
          at: 3,
        ),
      );
      await waitFor(() => setKeyCount() == 2);
      expect(sfus.single.lastKey, List<int>.filled(32, 9));

      s1.leaveGroupCall();
    });
  });
}
