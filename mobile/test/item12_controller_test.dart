// Item 12 controller flows: invite creation (hash-only on the wire),
// paste-to-join, join-error reason mapping, moderator decisions, fixed
// roles, the announce toggle, reports and the device-local block list.

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/utils/invite.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

void main() {
  late FakeSocketService fake;
  late ChatController controller;

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    fake = FakeSocketService();
    controller = makeController(fake);
    signIn(fake);
  });

  tearDown(() => controller.dispose());

  group('invites', () {
    test('createInvite returns the link but sends only its hash', () async {
      final link = await controller.createInvite(
        'g-team',
        expiresMs: 7 * 24 * 60 * 60 * 1000,
        maxUses: 5,
        approval: true,
      );

      final parsed = parseInviteLink(link);
      expect(parsed, isNotNull);
      expect(parsed!.room, 'g-team');

      final payload = fake.payloadsOf(ChatEvents.groupInviteCreate).single
          as GroupInviteCreatePayload;
      expect(payload.groupId, 'g-team');
      expect(payload.keyHash, inviteKeyHash(parsed.key));
      expect(payload.keyHash, isNot(parsed.key));
      expect(payload.keyHash.length, 43);
      expect(payload.expiresMs, 7 * 24 * 60 * 60 * 1000);
      expect(payload.maxUses, 5);
      expect(payload.approval, isTrue);
      // The plaintext key never reaches the wire.
      expect(payload.toJson().values, isNot(contains(parsed.key)));
    });

    test('list and revoke emit their payloads; results land in the view', () {
      controller.listInvites('g-team');
      expect(
        (fake.payloadsOf(ChatEvents.groupInviteList).single
                as GroupInviteListPayload)
            .groupId,
        'g-team',
      );

      controller.revokeInvite('g-team', 'i-1');
      final revoke = fake.payloadsOf(ChatEvents.groupInviteRevoke).single
          as GroupInviteRevokePayload;
      expect(revoke.groupId, 'g-team');
      expect(revoke.inviteId, 'i-1');

      const invite = GroupInviteDto(
        inviteId: 'i-1',
        createdAt: 1,
        expiresAt: 2,
        maxUses: 5,
        uses: 1,
        revoked: false,
        approval: true,
      );
      fake.fire(
        ChatEvents.groupInviteListResult,
        const GroupInviteListResultPayload(
          groupId: 'g-team',
          invites: <GroupInviteDto>[invite],
        ),
      );
      expect(controller.invitesFor('g-team').single.inviteId, 'i-1');
      expect(controller.invitesFor('other-group'), isEmpty);
    });
  });

  group('paste-to-join', () {
    test('the key is hashed client-side before the emit', () async {
      final key = generateInviteKey();
      expect(await controller.joinGroupViaLink(buildInviteLink('g-1', key)), isTrue);

      final payload =
          fake.payloadsOf(ChatEvents.groupJoin).single as GroupJoinPayload;
      expect(payload.room, 'g-1');
      expect(payload.keyHash, inviteKeyHash(key));
      expect(payload.keyHash, isNot(key));
    });

    test('a malformed paste is refused without an emit', () async {
      expect(await controller.joinGroupViaLink('not a link'), isFalse);
      expect(fake.payloadsOf(ChatEvents.groupJoin), isEmpty);
      expect(controller.error, 'That invite link is not valid');
    });

    test('every join-error reason maps to its message', () {
      const messages = <String, String>{
        'invalid_key': 'That invite link is not valid',
        'expired': 'This invite has expired',
        'revoked': 'This invite was revoked',
        'exhausted': 'This invite has already been used up',
        'full': 'This group is full',
        'rate_limited': 'Too many attempts — wait a minute and try again',
      };
      for (final entry in messages.entries) {
        fake.fire(
          ChatEvents.groupJoinError,
          GroupJoinErrorPayload(reason: entry.key),
        );
        expect(controller.error, entry.value, reason: entry.key);
      }
      // Unknown reasons degrade to the generic message (no oracle).
      fake.fire(
        ChatEvents.groupJoinError,
        const GroupJoinErrorPayload(reason: 'brand_new_reason'),
      );
      expect(controller.error, 'That invite link is not valid');
    });

    test('pending joins, decisions and report acks surface notices', () {
      fake.fire(
        ChatEvents.groupJoined,
        const GroupJoinResultPayload(groupId: 'g-1', status: 'pending'),
      );
      expect(
        controller.error,
        'Join request sent — waiting for moderator approval',
      );

      fake.fire(
        ChatEvents.groupJoinDecided,
        const GroupJoinDecidedPayload(groupId: 'g-1', approved: true),
      );
      expect(controller.error, 'Your join request was approved');

      fake.fire(
        ChatEvents.groupJoinDecided,
        const GroupJoinDecidedPayload(groupId: 'g-1', approved: false),
      );
      expect(controller.error, 'Your join request was declined');

      fake.fire(ChatEvents.reportAcked);
      expect(controller.error, 'Report received');
    });
  });

  group('moderator surface', () {
    test('join queue: load + decide emit the right payloads', () {
      const request = GroupJoinRequestDto(
        userId: 'u-x',
        username: 'x',
        inviteId: 'i-1',
        requestedAt: 3,
      );
      fake.fire(
        ChatEvents.groupJoinRequestsResult,
        const GroupJoinRequestsResultPayload(
          groupId: 'g-team',
          requests: <GroupJoinRequestDto>[request],
        ),
      );
      expect(controller.joinRequestsFor('g-team').single.username, 'x');

      controller.loadJoinRequests('g-team');
      expect(
        (fake.payloadsOf(ChatEvents.groupJoinRequests).single
                as GroupJoinRequestsPayload)
            .groupId,
        'g-team',
      );

      controller.decideJoinRequest('g-team', 'x', true);
      final decide = fake.payloadsOf(ChatEvents.groupJoinDecide).single
          as GroupJoinDecidePayload;
      expect(decide.groupId, 'g-team');
      expect(decide.username, 'x');
      expect(decide.approved, isTrue);
    });

    test('role grants, announce toggle and reports emit their payloads', () {
      controller.setMemberRole('g-team', 'bob', 'moderator');
      final role = fake.payloadsOf(ChatEvents.groupMemberRole).single
          as GroupRoleSetPayload;
      expect(role.groupId, 'g-team');
      expect(role.username, 'bob');
      expect(role.role, 'moderator');

      controller.setAnnounceOnly('g-team', true);
      final announce = fake.payloadsOf(ChatEvents.groupAnnounceSet).single
          as GroupAnnounceSetPayload;
      expect(announce.groupId, 'g-team');
      expect(announce.enabled, isTrue);

      controller.sendReport(
        const ReportSendPayload(kind: 'user', target: 'bob', reason: 'spam'),
      );
      final report =
          fake.payloadsOf(ChatEvents.reportSend).single as ReportSendPayload;
      expect(report.kind, 'user');
      expect(report.target, 'bob');
      expect(report.reason, 'spam');
      expect(report.targetId, isNull);
    });
  });

  group('device-local block list', () {
    test('blocking drops that sender inbound until unblocked', () async {
      expect(await controller.blockUser('alice'), isTrue);
      expect(controller.isBlockedUser('alice'), isTrue);
      expect(controller.blocked, <String>['alice']);

      receivePrivate(
        fake,
        from: 'alice',
        fromUserId: 'u-alice',
        toUsername: 'me',
        timestamp: 1000,
      );
      receivePrivate(
        fake,
        from: 'bob',
        fromUserId: 'u-bob',
        toUsername: 'me',
        timestamp: 1001,
      );
      expect(controller.messagesForPeer('alice'), isEmpty);
      expect(controller.messagesForPeer('bob'), hasLength(1));

      receiveGroupMessage(
        fake,
        groupId: 'g-team',
        from: 'alice',
        fromUserId: 'u-alice',
        toUsername: 'me',
        timestamp: 1002,
      );
      expect(controller.groupMessagesFor('g-team'), isEmpty);

      expect(await controller.unblockUser('alice'), isTrue);
      expect(controller.isBlockedUser('alice'), isFalse);
    });
  });
}
