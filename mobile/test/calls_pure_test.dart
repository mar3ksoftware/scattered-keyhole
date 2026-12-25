// Item 13 pure logic: in-call chat bounds, hand reducers, redial list,
// SFU key convergence and speaker selection. No widgets, no sockets.

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/calls/call_chat.dart';
import 'package:scattered_keyhole/src/calls/call_hand.dart';
import 'package:scattered_keyhole/src/calls/recent_calls.dart';
import 'package:scattered_keyhole/src/calls/sfu_e2ee.dart';
import 'package:scattered_keyhole/src/calls/speaker.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';

void main() {
  group('call chat bounds', () {
    test('plaintext is clipped at the 500-char cap', () {
      final long = 'x' * 600;
      expect(clipCallChatText(long), hasLength(callChatMaxChars));
      expect(clipCallChatText('short'), 'short');
    });

    test('transcript keeps only the newest messages', () {
      var messages = <CallChatMessage>[];
      for (var i = 0; i < callChatMaxMessages + 25; i++) {
        messages = appendCallChat(
          messages,
          CallChatMessage(
            id: '$i',
            fromUsername: 'alice',
            text: 'm$i',
            at: i,
            self: false,
          ),
        );
      }
      expect(messages, hasLength(callChatMaxMessages));
      expect(messages.first.id, '25');
      expect(messages.last.id, '${callChatMaxMessages + 24}');
    });
  });

  group('call chat crypto', () {
    late E2eeSession alice;
    late E2eeSession bob;

    setUp(() async {
      alice = E2eeSession();
      bob = E2eeSession();
      final alicePublic = await alice.getPublicKey();
      final bobPublic = await bob.getPublicKey();
      await alice.deriveSharedSecret('bob', bobPublic);
      await bob.deriveSharedSecret('alice', alicePublic);
    });

    test('1:1 round-trips through the shared key', () async {
      final payload = await encryptCallChatDm(alice, 'bob', 'see you soon');
      expect(payload, isNotNull);
      final plain =
          await bob.decrypt('alice', payload!.ciphertext, payload.iv);
      expect(plain, 'see you soon');
    });

    test('a missing session fails closed with null', () async {
      final stranger = E2eeSession();
      expect(await encryptCallChatDm(stranger, 'bob', 'hi'), isNull);
    });

    test('group fan-out covers keyed members and the self entry', () async {
      final entries = await encryptCallChatGroup(
        alice,
        'alice',
        <String>['alice', 'bob', 'carol'], // carol has no session
        'hello all',
      );
      expect(entries, isNotNull);
      final targets = entries!.map((e) => e.to).toSet();
      expect(targets, <String>{'alice', 'bob'});
      final plain = await bob.decrypt(
        'alice',
        entries.firstWhere((e) => e.to == 'bob').ciphertext,
        entries.firstWhere((e) => e.to == 'bob').iv,
      );
      expect(plain, 'hello all');
    });
  });

  group('hand reducers', () {
    test('relay applies, no-ops return the same instance', () {
      final state = <String, bool>{};
      final raised = applyHandRelay(state, 'u-alice', true);
      expect(raised['u-alice'], isTrue);
      expect(applyHandRelay(raised, 'u-alice', true), same(raised));
      final lowered = applyHandRelay(raised, 'u-alice', false);
      expect(lowered.containsKey('u-alice'), isFalse);
      expect(applyHandRelay(lowered, 'u-alice', false), same(lowered));
    });

    test('snapshots keep only explicit true entries', () {
      final hands = handsFromSnapshot(<Object?, Object?>{
        'u-alice': true,
        'u-bob': false,
        'u-carol': 1,
        7: true,
      });
      expect(hands, <String, bool>{'u-alice': true});
      expect(handsFromSnapshot(null), isEmpty);
    });

    test('1:1 pair halves are independent', () {
      var pair = callHandDown;
      pair = applyCallHandPair(pair, CallHandWho.self, true);
      expect(pair.self, isTrue);
      expect(pair.peer, isFalse);
      pair = applyCallHandPair(pair, CallHandWho.peer, true);
      expect(pair.peer, isTrue);
      pair = applyCallHandPair(pair, CallHandWho.self, false);
      expect(pair.self, isFalse);
      expect(pair.peer, isTrue);
    });
  });

  group('redial list', () {
    test('newest peer leads and duplicates move to the front', () {
      var list = pushRecentCall(const [], 'alice', 1);
      list = pushRecentCall(list, 'bob', 2);
      list = pushRecentCall(list, 'alice', 3);
      expect(list.map((e) => e.peer), <String>['alice', 'bob']);
      expect(list.first.at, 3);
    });

    test('never grows past the cap', () {
      var list = <RecentCall>[];
      for (var i = 0; i < recentCallsCap + 5; i++) {
        list = pushRecentCall(list, 'peer$i', i);
      }
      expect(list, hasLength(recentCallsCap));
      expect(list.first.peer, 'peer${recentCallsCap + 4}');
      expect(list.last.peer, 'peer5');
    });

    test('the sheet shows only the requested slice', () {
      var list = <RecentCall>[];
      for (var i = 0; i < 6; i++) {
        list = pushRecentCall(list, 'peer$i', i);
      }
      expect(recentCallTargets(list, 3), hasLength(3));
      expect(recentCallTargets(list, 0), isEmpty);
    });
  });

  group('SFU key convergence', () {
    test('the smallest identity owns generation', () {
      expect(pickSfuKeyOwner(<String>['u2', 'u1', 'u3']), 'u1');
      expect(pickSfuKeyOwner(const <String>[]), isNull);
    });

    test('owner generates, holder syncs, others wait', () {
      // Lexicographic min is the owner: 'u-me' < 'u-zoe'.
      const identities = <String>['u-me', 'u-zoe'];
      final generate = decideSfuKeyAction('u-me', identities, null);
      expect(generate, isA<SfuKeyGenerate>());
      expect((generate as SfuKeyGenerate).key, hasLength(sfuKeyBytes));

      final state = SfuKeyState(key: generate.key, generator: 'u-me');
      expect(
        decideSfuKeyAction('u-me', identities, state),
        isA<SfuKeySync>(),
      );
      expect(
        decideSfuKeyAction('u-zoe', identities, state),
        isA<SfuKeySync>(),
      );
      expect(
        decideSfuKeyAction('u-zoe', identities, null),
        isA<SfuKeyWait>(),
      );
    });

    test('adoption only ever moves to a strictly smaller generator', () {
      final current = SfuKeyState(
        key: Uint8List.fromList(List<int>.filled(sfuKeyBytes, 1)),
        generator: 'u-bob',
      );
      expect(shouldAdoptSfuKey(null, 'u-zoe'), isTrue);
      expect(shouldAdoptSfuKey(current, 'u-alice'), isTrue);
      expect(shouldAdoptSfuKey(current, 'u-bob'), isFalse);
      expect(shouldAdoptSfuKey(current, 'u-zoe'), isFalse);
    });

    test('envelope round-trips and rejects malformed payloads', () {
      final key = Uint8List.fromList(List<int>.generate(sfuKeyBytes, (i) => i));
      final encoded = encodeSfuKeyEnvelope(key, 'u-me');
      final decoded = decodeSfuKeyEnvelope(encoded);
      expect(decoded, isNotNull);
      expect(decoded!.generator, 'u-me');
      expect(decoded.key, key);

      expect(decodeSfuKeyEnvelope('not json'), isNull);
      expect(decodeSfuKeyEnvelope('{"k":5,"by":"x"}'), isNull);
      expect(
        decodeSfuKeyEnvelope('{"k":"${base64Encode(<int>[1, 2, 3])}","by":"x"}'),
        isNull, // wrong key length
      );
    });
  });

  group('speaker selection', () {
    test('highest level above the threshold wins', () {
      expect(
        pickActiveSpeaker(<String, double>{'u-a': 0.2, 'u-b': 0.7}),
        'u-b',
      );
    });

    test('silence and sub-threshold noise ring nobody', () {
      expect(pickActiveSpeaker(<String, double>{'u-a': 0.01}), isNull);
      expect(pickActiveSpeaker(const <String, double>{}), isNull);
    });

    test('a tie means nobody clearly holds the floor', () {
      expect(
        pickActiveSpeaker(<String, double>{'u-a': 0.5, 'u-b': 0.5}),
        isNull,
      );
    });
  });
}
