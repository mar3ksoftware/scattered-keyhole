// Full-stack E2E against a live backend: two real ChatController clients —
// guest join, roster visibility, public-key exchange, bidirectional
// encrypted private messages over real Socket.IO transport.
//
// Skipped unless RUN_LIVE_E2E=1 (requires backend on SERVER_URL):
//   RUN_LIVE_E2E=1 flutter test test/e2e_live_test.dart
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/utils/envelope.dart';

void main() {
  final live = Platform.environment['RUN_LIVE_E2E'] == '1';
  final url = Platform.environment['SERVER_URL'] ?? 'http://localhost:3000';

  test(
    'two clients exchange E2EE messages through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);

      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () =>
            alice.users.any((u) => u.username == bName) &&
            bob.users.any((u) => u.username == aName),
        'both see each other in roster',
      );
      await _waitFor(
        () => alice.e2ee.hasSharedKey(bName) && bob.e2ee.hasSharedKey(aName),
        'shared keys derived on both sides',
      );

      expect(
        await alice.sendMessage(bName, 'hello from alice e2e'),
        isTrue,
        reason: 'alice send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.messagesForPeer(aName).isNotEmpty,
        'bob received message',
      );
      expect(bob.messagesForPeer(aName).last.body, 'hello from alice e2e');

      expect(
        await bob.sendMessage(aName, 'reply from bob'),
        isTrue,
        reason: 'bob send failed: ${bob.error}',
      );
      await _waitFor(
        () => alice.messagesForPeer(bName).isNotEmpty,
        'alice received reply',
      );
      // alice already has her own outgoing message in this bucket — wait for
      // bob's inbound reply specifically.
      await _waitFor(
        () => alice
            .messagesForPeer(bName)
            .any((m) => !m.isOwn && m.body == 'reply from bob'),
        'alice decrypted bob reply',
      );
      final reply = alice
          .messagesForPeer(bName)
          .lastWhere((m) => !m.isOwn);
      expect(reply.body, 'reply from bob');
    },
    timeout: const Timeout(Duration(seconds: 30)),
    skip: !live,
  );

  test(
    'group membership management and vote-kick through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final cName = 'charlie_$suffix';
      final dName = 'dave_$suffix';
      final groupName = 'Team_$suffix';

      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      final charlie = ChatController.forServer(serverUrl: url);
      final dave = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);
      addTearDown(charlie.dispose);
      addTearDown(dave.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);
      charlie.joinAsGuest(cName);
      await _waitFor(
        () => alice.me != null && bob.me != null && charlie.me != null,
        'three clients joined',
      );

      // charlie drops offline before the group exists.
      charlie.logout();

      alice.createGroup(groupName, <String>[bName, cName]);
      await _waitFor(
        () => alice.groups.any((g) => g.name == groupName),
        'alice received the new group',
      );
      await _waitFor(
        () => bob.groups.any((g) => g.name == groupName),
        'bob received the new group',
      );

      // The offline invitee stayed a member and finds the group on rejoin.
      charlie.joinAsGuest(cName);
      await _waitFor(() => charlie.me != null, 'charlie rejoined');
      await _waitFor(
        () => charlie.groups.any((g) => g.name == groupName),
        'charlie sees the group after rejoin',
      );

      dave.joinAsGuest(dName);
      await _waitFor(() => dave.me != null, 'dave joined');
      final groupId = alice
          .groups
          .firstWhere((g) => g.name == groupName)
          .groupId;
      alice.addMember(groupId, dName);
      await _waitFor(
        () => alice.groups
            .any((g) => g.groupId == groupId && g.members.length == 4),
        'dave added to the group',
      );

      // Two votes pass only in a three-member group (required = 2), so
      // charlie's part of the demo ends with an admin remove.
      alice.removeMember(groupId, cName);
      await _waitFor(
        () => alice.groups
            .any((g) => g.groupId == groupId && g.members.length == 3),
        'charlie removed from the group',
      );

      alice.kickVote(groupId, bName);
      dave.kickVote(groupId, bName);
      await _waitFor(
        () =>
            !bob.groups.any((g) => g.groupId == groupId) &&
            (bob.error?.startsWith('You were voted out of') ?? false),
        'bob voted out with the toast',
      );
      expect(bob.error, 'You were voted out of $groupName.');

      await _waitFor(
        () => alice.groups
            .any((g) => g.groupId == groupId && g.members.length == 2),
        'alice sees the two remaining members',
      );
      await _waitFor(
        () => dave.groups
            .any((g) => g.groupId == groupId && g.members.length == 2),
        'dave sees the two remaining members',
      );
      final survivors = alice.groups
          .firstWhere((g) => g.groupId == groupId)
          .members
          .map((m) => m.username);
      expect(survivors, unorderedEquals(<String>[aName, dName]));

      // A fresh join snapshot must list every name that ever joined.
      bob.logout();
      bob.joinAsGuest(bName);
      await _waitFor(() => bob.me != null, 'bob rejoined');
      await _waitFor(
        () => <String>[aName, bName, cName, dName]
            .every(bob.directory.contains),
        'bob directory lists everyone',
      );
      expect(
        <String>[aName, bName, cName, dName].every(alice.directory.contains),
        isTrue,
      );
    },
    timeout: const Timeout(Duration(seconds: 90)),
    skip: !live,
  );

  test(
    'media attachment round trip through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);

      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () =>
            alice.e2ee.hasSharedKey(bName) && bob.e2ee.hasSharedKey(aName),
        'shared keys derived on both sides',
      );
      await _waitFor(() => alice.mediaToken != null, 'alice media token');
      await _waitFor(() => bob.mediaToken != null, 'bob media token');

      // Video mime skips the EXIF path, so no image fixture is needed here;
      // the bytes still have to be a parseable ISO-BMFF box sequence
      // (item 11.2 rejects files the scrub cannot parse).
      final original = _tinyMp4();
      expect(
        await alice.sendMediaMessage(
          bName,
          original,
          mime: 'video/mp4',
          name: 'clip.mp4',
        ),
        isTrue,
        reason: 'alice media send failed: ${alice.error}',
      );

      await _waitFor(
        () => bob.messagesForPeer(aName).any((message) => message.media != null),
        'bob received the media message',
      );
      final received = bob
          .messagesForPeer(aName)
          .lastWhere((message) => message.media != null);
      final descriptor = received.media!;
      expect(descriptor.mime, 'video/mp4');
      expect(descriptor.name, 'clip.mp4');
      expect(descriptor.size, original.length);

      final fetched = await bob.loadMedia(descriptor);
      expect(fetched.status, 'ready', reason: 'media fetch did not succeed');
      expect(fetched.bytes, orderedEquals(original));
    },
    timeout: const Timeout(Duration(seconds: 30)),
    skip: !live,
  );

  test(
    'chunked file upload with caption and album through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);

      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () =>
            alice.e2ee.hasSharedKey(bName) && bob.e2ee.hasSharedKey(aName),
        'shared keys derived on both sides',
      );
      await _waitFor(() => alice.mediaToken != null, 'alice media token');
      await _waitFor(() => bob.mediaToken != null, 'bob media token');

      // Larger than one 4 MiB chunk: exercises PUT /part/:i + commit for
      // real, plus the caption/album envelope end to end.
      const chunk = 4 * 1024 * 1024;
      final big = Uint8List(chunk + 123);
      for (var i = 0; i < big.length; i++) {
        big[i] = i & 0xFF;
      }
      final small = Uint8List.fromList(const <int>[9, 8, 7, 6]);

      expect(
        await alice.sendMediaFiles(
          <StagedAttachment>[
            (
              bytes: big,
              mime: 'application/pdf',
              name: 'report.pdf',
              duration: null,
            ),
            (
              bytes: small,
              mime: 'application/pdf',
              name: 'note.pdf',
              duration: null,
            ),
          ],
          ConversationTarget.dm(bName),
          caption: 'quarterly report',
        ),
        isTrue,
        reason: 'alice send failed: ${alice.error}',
      );

      await _waitFor(
        () => bob.messagesForPeer(aName).any((message) => message.media != null),
        'bob received the media message',
      );
      final received =
          bob.messagesForPeer(aName).lastWhere((message) => message.media != null);
      expect(received.mediaCap, 'quarterly report');
      expect(received.mediaAlbum, hasLength(1));
      expect(received.mediaAlbum!.single.name, 'note.pdf');
      expect(received.media!.n, 2, reason: 'descriptor should be chunked');
      expect(received.media!.cs, chunk);
      expect(received.media!.size, chunk + 123);

      final primary = await bob.loadMedia(received.media!);
      expect(primary.status, 'ready', reason: 'primary fetch failed');
      expect(primary.bytes, orderedEquals(big));

      final extra = await bob.loadMedia(received.mediaAlbum!.single);
      expect(extra.status, 'ready', reason: 'album fetch failed');
      expect(extra.bytes, orderedEquals(small));
    },
    timeout: const Timeout(Duration(seconds: 90)),
    skip: !live,
  );

  test(
    'typing, reactions, edits, and read receipts through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);

      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () =>
            alice.e2ee.hasSharedKey(bName) && bob.e2ee.hasSharedKey(aName),
        'shared keys derived on both sides',
      );

      // Message 1: a plain text send. Its wire id is what every later
      // tier-1 operation (reply, react, edit, delete) has to target.
      expect(
        await alice.sendMessage(bName, 'original body'),
        isTrue,
        reason: 'alice send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.messagesForPeer(aName).any((m) => m.body == 'original body'),
        'bob decrypted message 1',
      );
      final targetId = bob
          .messagesForPeer(aName)
          .firstWhere((m) => m.body == 'original body')
          .id;
      expect(targetId, isNotEmpty, reason: 'relay dropped the message id');
      await _waitFor(
        () => alice.messagesForPeer(bName).any((m) => m.id == targetId),
        'alice echo carries the same id',
      );
      final sentAt = alice
          .messagesForPeer(bName)
          .firstWhere((m) => m.id == targetId)
          .timestamp;

      // A reply wraps the {id, u, e} ref back to message 1 (spec C4).
      expect(
        await alice.sendMessage(
          bName,
          'reply body',
          reply: buildReplyRef(
            id: targetId,
            username: aName,
            excerpt: 'original body',
          ),
        ),
        isTrue,
        reason: 'alice reply failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.messagesForPeer(aName).any((m) => m.body == 'reply body'),
        'bob received the reply',
      );
      final reply = bob
          .messagesForPeer(aName)
          .firstWhere((m) => m.body == 'reply body');
      expect(reply.reply, isNotNull, reason: 'reply ref dropped in transit');
      expect(reply.reply!['id'], targetId);
      expect(reply.reply!['u'], aName);

      // Bob's 👍 aggregates into alice's reaction state (C5).
      bob.toggleReaction(ConversationTarget.dm(aName), targetId, '👍');
      await _waitFor(
        () => alice.reactionsFor(targetId)['👍']?.contains(bName) ?? false,
        'alice observes bob\'s reaction',
      );
      expect(alice.reactionsFor(targetId)['👍'], contains(bName));

      // Alice edits message 1; bob gets the new body and the edited flag (C6).
      expect(
        await alice.editMessage(
          ConversationTarget.dm(bName),
          targetId,
          'edited body',
        ),
        isTrue,
        reason: 'alice edit failed: ${alice.error}',
      );
      await _waitFor(
        () {
          final matches = bob
              .messagesForPeer(aName)
              .where((m) => m.id == targetId)
              .toList();
          return matches.isNotEmpty &&
              matches.last.body == 'edited body' &&
              matches.last.edited;
        },
        'bob sees the edited body with the edited flag',
      );

      // Opening the conversation is bob's read trigger (C2); the receipt
      // travels back with an upTo covering message 1's timestamp.
      bob.selectPeer(aName);
      await _waitFor(
        () => alice.readUpToFor(bName) >= sentAt,
        'alice observes bob\'s read receipt',
      );
      expect(alice.readUpToFor(bName), greaterThanOrEqualTo(sentAt));

      // Bob starts typing: the first flag relays immediately (the backend
      // only debounces duplicates), and alice's client auto-hides after
      // 6 s — so assert inside that window (C1).
      bob.sendTyping(ConversationTarget.dm(aName));
      await _waitFor(
        () => alice.typingUsernamesIn(peer: bName).contains(bName),
        'alice observes bob typing',
      );
      bob.stopTyping();

      // Alice deletes message 1; bob's copy flips to a tombstone (C6).
      alice.deleteMessage(ConversationTarget.dm(bName), targetId);
      await _waitFor(
        () => bob
            .messagesForPeer(aName)
            .any((m) => m.id == targetId && m.deleted),
        'bob sees the tombstone',
      );
      expect(
        bob.messagesForPeer(aName).firstWhere((m) => m.id == targetId).deleted,
        isTrue,
      );
    },
    timeout: const Timeout(Duration(seconds: 60)),
    skip: !live,
  );

  test(
    'polls and voice media through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);

      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () =>
            alice.e2ee.hasSharedKey(bName) && bob.e2ee.hasSharedKey(aName),
        'shared keys derived on both sides',
      );
      await _waitFor(() => alice.mediaToken != null, 'alice media token');
      await _waitFor(() => bob.mediaToken != null, 'bob media token');

      // Alice creates a poll; bob decrypts the {t:'poll'} envelope.
      expect(
        await alice.sendPoll(bName, 'Coffee or tea?', <String>[
          'Coffee',
          'Tea',
        ]),
        isTrue,
        reason: 'alice poll send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob
            .messagesForPeer(aName)
            .any((m) => m.poll?.question == 'Coffee or tea?'),
        'bob decrypted the poll',
      );
      final pollMessage = bob
          .messagesForPeer(aName)
          .firstWhere((m) => m.poll != null);
      final pollId = pollMessage.id;
      expect(pollMessage.poll!.options, <String>['Coffee', 'Tea']);

      // Bob votes Tea; alice's tally reflects it.
      bob.votePoll(ConversationTarget.dm(aName), pollId, 1);
      await _waitFor(
        () => alice.pollTalliesFor(pollId)[bName] == 1,
        'alice sees bob\'s first vote',
      );

      // Last-write-wins: bob switches to Coffee and the tally follows.
      bob.votePoll(ConversationTarget.dm(aName), pollId, 0);
      await _waitFor(
        () => alice.pollTalliesFor(pollId)[bName] == 0,
        'alice sees bob\'s revote',
      );
      expect(alice.pollTalliesFor(pollId), <String, int>{bName: 0});

      // The author closes the poll; bob observes the closed flag.
      alice.closePoll(ConversationTarget.dm(bName), pollId);
      await _waitFor(
        () => bob.isPollClosed(pollId),
        'bob sees the closed poll',
      );
      expect(alice.isPollClosed(pollId), isTrue);

      // A late vote after close is refused client-side (tally unchanged).
      bob.votePoll(ConversationTarget.dm(aName), pollId, 1);
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(alice.pollTalliesFor(pollId), <String, int>{bName: 0});

      // Synthetic voice note: audio descriptor with duration. The bytes
      // must be parseable ISO-BMFF — the scrub (item 11.2) rejects fakes.
      final audio = _tinyMp4();
      expect(
        await alice.sendMediaMessage(
          bName,
          audio,
          mime: 'audio/mp4',
          name: 'note.m4a',
          duration: 7,
        ),
        isTrue,
        reason: 'alice voice send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob
            .messagesForPeer(aName)
            .any((m) => m.media?.mime == 'audio/mp4'),
        'bob received the voice message',
      );
      final voice = bob
          .messagesForPeer(aName)
          .lastWhere((m) => m.media?.mime == 'audio/mp4');
      expect(voice.media!.name, 'note.m4a');
      expect(voice.media!.size, audio.length);
      expect(voice.media!.d, 7.0);

      final fetched = await bob.loadMedia(voice.media!);
      expect(fetched.status, 'ready', reason: 'voice fetch did not succeed');
      expect(fetched.bytes, orderedEquals(audio));
    },
    timeout: const Timeout(Duration(seconds: 60)),
    skip: !live,
  );

  test(
    'pins, group metadata, and disappearing timers through live backend',
    () async {
      final suffix = DateTime.now().millisecondsSinceEpoch % 100000;
      final aName = 'alice_$suffix';
      final bName = 'bob_$suffix';
      final groupName = 'Team_$suffix';
      final alice = ChatController.forServer(serverUrl: url);
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      addTearDown(bob.dispose);

      alice.joinAsGuest(aName);
      bob.joinAsGuest(bName);
      await _waitFor(() => alice.me != null && bob.me != null, 'both joined');
      await _waitFor(
        () => alice.users.any((u) => u.username == bName) &&
            bob.users.any((u) => u.username == aName),
        'roster',
      );

      // Group creation.
      alice.createGroup(groupName, <String>[bName]);
      await _waitFor(
        () => alice.groups.any((g) => g.name == groupName),
        'alice group',
      );
      await _waitFor(
        () => bob.groups.any((g) => g.name == groupName),
        'bob group',
      );
      final group = alice.groups.firstWhere((g) => g.name == groupName);
      final groupId = group.groupId;
      // Bob is not an admin.
      final bobGroup = bob.groups.firstWhere((g) => g.groupId == groupId);
      expect(bobGroup.isAdmin(bName), isFalse);
      expect(group.isAdmin(aName), isTrue);

      // Group metadata update by admin applies to both.
      alice.updateGroup(groupId, 'Renamed_$suffix', 'a description');
      await _waitFor(
        () => alice.groups.any((g) =>
            g.groupId == groupId && g.name == 'Renamed_$suffix' &&
            g.description == 'a description'),
        'alice sees updated group',
      );
      await _waitFor(
        () => bob.groups.any((g) =>
            g.groupId == groupId && g.name == 'Renamed_$suffix' &&
            g.description == 'a description'),
        'bob sees updated group',
      );

      // Non-admin update is rejected.
      bob.updateGroup(groupId, 'Hacked', '');
      await _waitFor(
        () => bob.error != null &&
            bob.error!.contains('Only admins can update group info'),
        'bob rejected for group update',
      );

      // Pin flow: alice sends a message, then pins it.
      expect(
        await alice.sendGroupMessage(groupId, 'pin me'),
        isTrue,
        reason: 'alice send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.groupMessagesFor(groupId).isNotEmpty,
        'bob received group message',
      );
      final msg = alice.groupMessagesFor(groupId).last;
      final msgId = msg.id;
      expect(msgId, isNotNull);
      alice.sendPin('group:$groupId', msgId, true);
      await _waitFor(
        () => alice.pinnedMessageId('group:$groupId') == msgId &&
            bob.pinnedMessageId('group:$groupId') == msgId,
        'pin propagates',
      );

      // Member pin rejected.
      // bob needs a message to attempt pinning; reuse alice's message id.
      bob.sendPin('group:$groupId', msgId, true);
      await _waitFor(
        () => bob.error != null &&
            bob.error!.contains('Only admins can pin messages'),
        'bob rejected for pin',
      );

      // DM disappearing timer + expiresAt.
      alice.setDisappearing('dm:$bName', 86400);
      await _waitFor(
        () => alice.timerSecondsFor(ConversationTarget.dm(bName)) == 86400,
        'alice dm timer set',
      );
      // bob's client-side timer may not update via join-heal until reconnect;
      // the send path uses alice's timer.
      expect(
        await alice.sendMessage(bName, 'vanishing dm'),
        isTrue,
        reason: 'alice dm send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.messagesForPeer(aName).any((m) => m.body == 'vanishing dm'),
        'bob received dm',
      );
      final dmMsg = bob.messagesForPeer(aName).lastWhere((m) => m.body == 'vanishing dm');
      expect(dmMsg.expiresAt, isNotNull);
      final now = DateTime.now().millisecondsSinceEpoch;
      expect(dmMsg.expiresAt!, closeTo(now + 86400 * 1000, 10000));

      // Group disappearing timer + expiresAt.
      alice.setDisappearing('group:$groupId', 86400);
      await _waitFor(
        () => alice.timerSecondsFor(ConversationTarget.group(groupId)) == 86400,
        'alice group timer set',
      );
      expect(
        await alice.sendGroupMessage(groupId, 'vanishing group'),
        isTrue,
        reason: 'alice group send failed: ${alice.error}',
      );
      await _waitFor(
        () => bob.groupMessagesFor(groupId).any((m) => m.body == 'vanishing group'),
        'bob received group msg',
      );
      final gMsg = bob.groupMessagesFor(groupId).lastWhere((m) => m.body == 'vanishing group');
      expect(gMsg.expiresAt, isNotNull);
      final now2 = DateTime.now().millisecondsSinceEpoch;
      expect(gMsg.expiresAt!, closeTo(now2 + 86400 * 1000, 10000));
    },
    timeout: const Timeout(Duration(seconds: 60)),
    skip: !live,
  );

  // Cross checks (item 11): web <-> mobile through one live backend. The
  // web side is driven by Playwright (`.slim/notes` live-check script), so
  // these two tests run around it: X first (message queued for the offline
  // account), then Y in the background while the browser sends its file.
  test(
    'mobile guest sends media to a registered web user through live backend',
    () async {
      final alice = ChatController.forServer(serverUrl: url);
      addTearDown(alice.dispose);
      alice.joinAsGuest('mxto_web');

      await _waitFor(() => alice.me != null, 'mxto_web joined');
      await _waitFor(() => alice.mediaToken != null, 'mxto_web media token');

      // The DM is end-to-end encrypted: wait for walice's browser session
      // to come online and derive the shared key before sending.
      final keyDeadline = DateTime.now().add(const Duration(seconds: 75));
      while (DateTime.now().isBefore(keyDeadline) &&
          !alice.e2ee.hasSharedKey('walice')) {
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
      expect(
        alice.e2ee.hasSharedKey('walice'),
        isTrue,
        reason: 'walice never came online to derive the shared key',
      );

      final payload = Uint8List.fromList(const <int>[1, 2, 3, 4, 5, 6, 7, 8]);
      expect(
        await alice.sendMediaFiles(
          <StagedAttachment>[
            (
              bytes: payload,
              mime: 'application/pdf',
              name: 'mobile-note.pdf',
              duration: null,
            ),
          ],
          ConversationTarget.dm('walice'),
          caption: 'hello from mobile',
        ),
        isTrue,
        reason: 'mxto_web send failed: ${alice.error}',
      );
      await _waitFor(
        () => alice
            .messagesForPeer('walice')
            .any((message) => message.media != null),
        'sender echo with media',
      );
    },
    timeout: const Timeout(Duration(seconds: 60)),
    skip: !live,
  );

  test(
    'mobile guest receives media sent by the web client through live backend',
    () async {
      final bob = ChatController.forServer(serverUrl: url);
      addTearDown(bob.dispose);
      bob.joinAsGuest('mxfrom_web');

      await _waitFor(() => bob.me != null, 'mxfrom_web joined');
      await _waitFor(() => bob.mediaToken != null, 'mxfrom_web media token');

      // The browser sends while this client is online; allow the whole
      // Playwright script time to reach step 4.
      final deadline = DateTime.now().add(const Duration(seconds: 75));
      while (DateTime.now().isBefore(deadline) &&
          !bob.messagesForPeer('walice').any((message) => message.media != null)) {
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
      expect(
        bob.messagesForPeer('walice').any((message) => message.media != null),
        isTrue,
        reason: 'media from the web client never arrived',
      );
      final received = bob
          .messagesForPeer('walice')
          .lastWhere((message) => message.media != null);
      expect(received.mediaCap, 'sent from web');
      final fetched = await bob.loadMedia(received.media!);
      expect(fetched.status, 'ready', reason: 'web-sent media fetch failed');
      expect(fetched.bytes, isNotEmpty);
    },
    timeout: const Timeout(Duration(seconds: 90)),
    skip: !live,
  );
}

/// Minimal valid ISO-BMFF fixture (`ftyp` + `free`) that survives the
/// mandatory metadata scrub (item 11.2); fake bytes are rejected on send.
Uint8List _tinyMp4() => Uint8List.fromList(const <int>[
  0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
  0, 0, 0, 12, 0x66, 0x72, 0x65, 0x65, 1, 2, 3, 4,
]);

Future<void> _waitFor(bool Function() cond, String what) async {
  final deadline = DateTime.now().add(const Duration(seconds: 10));
  while (DateTime.now().isBefore(deadline)) {
    if (cond()) return;
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }
  fail('timeout waiting for: $what');
}
