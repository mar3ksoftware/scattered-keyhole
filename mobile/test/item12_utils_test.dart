// Item 12 pure logic: invite link build/parse + key hashing, client-side
// poll ballot validation/tallying and the device-local block list.
// Dart counterparts of frontend/src/lib/{invite,polls,blocks}.ts.

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/utils/blocks.dart';
import 'package:scattered_keyhole/src/utils/invite.dart';
import 'package:scattered_keyhole/src/utils/polls.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  const key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // 43 chars

  group('invite links', () {
    test('build → parse round-trips room and plaintext key', () {
      final link = buildInviteLink('g-team', key);
      expect(link, startsWith('sk://join?room=g-team&key='));
      final parsed = parseInviteLink(link);
      expect(parsed, isNotNull);
      expect(parsed!.room, 'g-team');
      expect(parsed.key, key);
    });

    test('accepts a full URL carrying ?join= and a raw ?join= query', () {
      final link = buildInviteLink('g room', key);
      final encoded = Uri.encodeComponent(link);

      final fromUrl = parseInviteLink('https://chat.example.com/?join=$encoded');
      expect(fromUrl, isNotNull);
      expect(fromUrl!.room, 'g room');
      expect(fromUrl.key, key);

      final fromQuery = parseInviteLink('anything?join=$encoded');
      expect(fromQuery, isNotNull);
      expect(fromQuery!.room, 'g room');
    });

    test('rejects malformed input without throwing', () {
      expect(parseInviteLink(''), isNull);
      expect(parseInviteLink('   '), isNull);
      expect(parseInviteLink('hello world'), isNull);
      expect(parseInviteLink('sk://join?room=g-team'), isNull); // no key
      expect(parseInviteLink('sk://join?key=$key'), isNull); // no room
      expect(
        parseInviteLink('sk://join?room=g-team&key=tooshort'),
        isNull,
      );
      expect(
        parseInviteLink('sk://join?room=g-team&key=${'A' * 42}'),
        isNull,
      );
      // Malformed percent escapes must not throw.
      expect(parseInviteLink('sk://join?room=%zz&key=$key'), isNull);
      // Recursive ?join= payloads are refused.
      final inner = buildInviteLink('g-team', key);
      expect(
        parseInviteLink(
          'https://x/?join=${Uri.encodeComponent('https://x/?join=${Uri.encodeComponent(inner)}')}',
        ),
        isNull,
      );
    });

    test('keys are 43-char base64url, hashes are deterministic digests', () {
      final a = generateInviteKey();
      final b = generateInviteKey();
      expect(a.length, 43);
      expect(RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(a), isTrue);
      expect(a, isNot(b));

      expect(inviteKeyHash(a), inviteKeyHash(a));
      expect(inviteKeyHash(a).length, 43);
      expect(inviteKeyHash(a), isNot(a));
      // Known vector: base64url(sha256('test')), no padding.
      expect(inviteKeyHash('test'), 'n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg');
    });
  });

  group('poll ballots', () {
    test('validateBallot enforces each mode shape', () {
      // single / quiz: exactly one in-range index.
      expect(validateBallot('single', 3, 0), isTrue);
      expect(validateBallot('single', 3, 2), isTrue);
      expect(validateBallot('single', 3, 3), isFalse);
      expect(validateBallot('single', 3, -1), isFalse);
      expect(validateBallot('single', 3, <int>[0]), isFalse);
      expect(validateBallot('single', 3, null), isFalse);
      expect(validateBallot('quiz', 3, 1), isTrue);
      expect(validateBallot('quiz', 3, 5), isFalse);

      // multi: non-empty, unique, in-range subset.
      expect(validateBallot('multi', 3, <int>[0, 2]), isTrue);
      expect(validateBallot('multi', 3, <int>[1]), isTrue);
      expect(validateBallot('multi', 3, <int>[]), isFalse);
      expect(validateBallot('multi', 3, <int>[1, 1]), isFalse);
      expect(validateBallot('multi', 3, <int>[0, 3]), isFalse);
      expect(validateBallot('multi', 3, '0'), isFalse);

      // ranked: a full permutation of every option.
      expect(validateBallot('ranked', 3, <int>[2, 0, 1]), isTrue);
      expect(validateBallot('ranked', 3, <int>[0, 1]), isFalse);
      expect(validateBallot('ranked', 3, <int>[0, 0, 2]), isFalse);
      expect(validateBallot('ranked', 3, <int>[0, 1, 3]), isFalse);
    });

    test('tallyPoll counts votes and skips invalid leftovers', () {
      final single = tallyPoll('single', 3, <String, PollBallot>{
        'a': 0,
        'b': 1,
        'c': 0,
        'bad': 9, // out of range — skipped, not thrown
      });
      expect(single.perOption, <int>[2, 1, 0]);
      expect(single.total, 3);

      final multi = tallyPoll('multi', 3, <String, PollBallot>{
        'a': <int>[0, 2],
        'b': <int>[1],
      });
      expect(multi.perOption, <int>[1, 1, 1]);
      expect(multi.total, 2);

      // Ranked: Borda points (n-1 for first … 0 for last).
      final ranked = tallyPoll('ranked', 3, <String, PollBallot>{
        'a': <int>[2, 0, 1], // 2→+2, 0→+1, 1→+0
      });
      expect(ranked.perOption, <int>[1, 0, 2]);
      expect(ranked.total, 1);
    });

    test('isQuizAnswerCorrect only answers for revealed quizzes', () {
      const quiz = PollDefinition(
        question: 'Q?',
        options: <String>['a', 'b'],
        mode: 'quiz',
        correct: <int>[1],
      );
      expect(isQuizAnswerCorrect(quiz, 1), isTrue);
      expect(isQuizAnswerCorrect(quiz, 0), isFalse);
      expect(isQuizAnswerCorrect(quiz, <int>[1]), isFalse);

      const unrevealed = PollDefinition(
        question: 'Q?',
        options: <String>['a', 'b'],
        mode: 'quiz',
      );
      expect(isQuizAnswerCorrect(unrevealed, 1), isNull);

      const single = PollDefinition(question: 'Q?', options: <String>['a', 'b']);
      expect(isQuizAnswerCorrect(single, 1), isNull);
    });
  });

  group('device-local block list', () {
    setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

    test('add/remove/read round-trips and dedupes', () async {
      expect(await readBlocked(), isEmpty);

      expect(await addBlocked('alice'), <String>['alice']);
      expect(await addBlocked('alice'), isNull); // already there
      expect(await addBlocked('bob'), <String>['alice', 'bob']);
      expect(await readBlocked(), <String>['alice', 'bob']);

      expect(await removeBlocked('alice'), <String>['bob']);
      expect(await removeBlocked('alice'), isNull); // already gone
      final remaining = await readBlocked();
      expect(isBlocked('bob', remaining), isTrue);
      expect(isBlocked('alice', remaining), isFalse);
    });

    test('a corrupt stored value degrades to an empty list', () async {
      SharedPreferences.setMockInitialValues(<String, Object>{
        'sk.blocked': '{not json',
      });
      expect(await readBlocked(), isEmpty);
    });
  });
}
