// Item 12 UI: the composer's quiz mode gate, the paste-to-join sheet,
// the moderator invite sheet (create + QR + revoke + join queue) and the
// profile quick view's block/report actions.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/ui/theme/app_theme.dart';
import 'package:scattered_keyhole/src/ui/widgets/invite_sheet.dart';
import 'package:scattered_keyhole/src/ui/widgets/join_group_sheet.dart';
import 'package:scattered_keyhole/src/ui/widgets/message_composer.dart';
import 'package:scattered_keyhole/src/ui/widgets/profile_quick_view_sheet.dart';
import 'package:scattered_keyhole/src/utils/invite.dart';

import 'ui_test_support.dart';

void main() {
  late FakeSocketService fake;
  late ChatController controller;

  setUp(() {
    fake = FakeSocketService();
    controller = makeController(fake);
    signIn(fake);
  });

  tearDown(() => controller.dispose());

  Future<void> pumpHost(WidgetTester tester, Widget child) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(),
        home: Scaffold(body: child),
      ),
    );
    await tester.pump();
  }

  FilledButton pollSendButton(WidgetTester tester) =>
      tester.widget<FilledButton>(find.byKey(const Key('poll-send')));

  group('composer quiz mode', () {
    testWidgets('send waits for a correct answer and passes mode + set', (
      tester,
    ) async {
      (String, List<String>, String, List<int>?)? sent;
      Future<bool> onSendPoll(
        String question,
        List<String> options,
        String mode,
        List<int>? correct,
      ) async {
        sent = (question, options, mode, correct);
        return true;
      }

      await pumpHost(
        tester,
        MessageComposer(
          enabled: true,
          onSend: (_, {int? burnSeconds}) async => true,
          onSendPoll: onSendPoll,
        ),
      );
      await tester.tap(find.byKey(const Key('poll-toggle-button')));
      await tester.pump();

      await tester.tap(find.byKey(const Key('poll-mode-quiz')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('poll-question')),
        'Capitals?',
      );
      await tester.enterText(find.byKey(const Key('poll-option-0')), 'Paris');
      await tester.enterText(find.byKey(const Key('poll-option-1')), 'Berlin');
      await tester.pump();

      // Quiz without a marked correct answer cannot be sent.
      expect(pollSendButton(tester).onPressed, isNull);

      await tester.tap(find.byKey(const Key('poll-correct-1')));
      await tester.pump();
      expect(pollSendButton(tester).onPressed, isNotNull);

      await tester.tap(find.byKey(const Key('poll-send')));
      await tester.pumpAndSettle();

      expect(sent, isNotNull);
      expect(sent!.$1, 'Capitals?');
      expect(sent!.$2, <String>['Paris', 'Berlin']);
      expect(sent!.$3, 'quiz');
      expect(sent!.$4, <int>[1]);
    });

    testWidgets('single mode still sends with no correct set', (tester) async {
      (String, List<String>, String, List<int>?)? sent;
      await pumpHost(
        tester,
        MessageComposer(
          enabled: true,
          onSend: (_, {int? burnSeconds}) async => true,
          onSendPoll: (question, options, mode, correct) async {
            sent = (question, options, mode, correct);
            return true;
          },
        ),
      );
      await tester.tap(find.byKey(const Key('poll-toggle-button')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('poll-question')),
        'Lunch?',
      );
      await tester.enterText(find.byKey(const Key('poll-option-0')), 'Pizza');
      await tester.enterText(find.byKey(const Key('poll-option-1')), 'Sushi');
      await tester.pump();
      await tester.tap(find.byKey(const Key('poll-send')));
      await tester.pumpAndSettle();

      expect(sent!.$3, 'single');
      expect(sent!.$4, isNull);
    });
  });

  group('paste-to-join sheet', () {
    testWidgets('junk stays put with an error; a real link hashes and sends', (
      tester,
    ) async {
      await pumpHost(tester, JoinGroupSheet(controller: controller));

      await tester.enterText(
        find.byKey(const Key('join-link-field')),
        'not a link',
      );
      await tester.tap(find.byKey(const Key('join-submit')));
      await tester.pump();
      expect(controller.error, 'That invite link is not valid');
      expect(fake.payloadsOf(ChatEvents.groupJoin), isEmpty);

      final key = generateInviteKey();
      await tester.enterText(
        find.byKey(const Key('join-link-field')),
        buildInviteLink('g-1', key),
      );
      await tester.tap(find.byKey(const Key('join-submit')));
      await tester.pumpAndSettle();

      final payload =
          fake.payloadsOf(ChatEvents.groupJoin).single as GroupJoinPayload;
      expect(payload.room, 'g-1');
      expect(payload.keyHash, inviteKeyHash(key));
      expect(payload.keyHash, isNot(key));
      // Drop the 24h notice timer before the binding checks for leaks.
      controller.clearError();
    });
  });

  group('invite sheet', () {
    testWidgets('create shows the link + QR, revoke and queue decide work', (
      tester,
    ) async {
      await pumpHost(
        tester,
        InviteSheet(controller: controller, group: groupInfo()),
      );
      // Opening the sheet asks the server for the list and the queue.
      expect(
        (fake.payloadsOf(ChatEvents.groupInviteList).single
                as GroupInviteListPayload)
            .groupId,
        'g-team',
      );
      expect(
        (fake.payloadsOf(ChatEvents.groupJoinRequests).single
                as GroupJoinRequestsPayload)
            .groupId,
        'g-team',
      );

      await tester.tap(find.byKey(const Key('invite-create')));
      await tester.pumpAndSettle();

      final parsed = parseInviteLink(
        tester.widget<SelectableText>(
          find.descendant(
            of: find.byType(InviteSheet),
            matching: find.byType(SelectableText),
          ),
        ).data ?? '',
      );
      expect(parsed, isNotNull);
      expect(parsed!.room, 'g-team');
      expect(find.byKey(const Key('invite-qr')), findsOneWidget);
      final created = fake.payloadsOf(ChatEvents.groupInviteCreate).single
          as GroupInviteCreatePayload;
      expect(created.keyHash, inviteKeyHash(parsed.key));
      expect(created.keyHash, isNot(parsed.key));

      // An active invite arrives with a revoke action.
      fake.fire(
        ChatEvents.groupInviteListResult,
        const GroupInviteListResultPayload(
          groupId: 'g-team',
          invites: <GroupInviteDto>[
            GroupInviteDto(
              inviteId: 'i-1',
              createdAt: 1,
              expiresAt: 2,
              maxUses: 5,
              uses: 1,
              revoked: false,
              approval: false,
            ),
          ],
        ),
      );
      await tester.pumpAndSettle();
      final revokeButton = find.byKey(const Key('invite-revoke-i-1'));
      await tester.ensureVisible(revokeButton);
      await tester.pump();
      await tester.tap(revokeButton);
      await tester.pump();
      final revoke = fake.payloadsOf(ChatEvents.groupInviteRevoke).single
          as GroupInviteRevokePayload;
      expect(revoke.groupId, 'g-team');
      expect(revoke.inviteId, 'i-1');

      // A queued join request gets approve/decide buttons.
      fake.fire(
        ChatEvents.groupJoinRequestsResult,
        const GroupJoinRequestsResultPayload(
          groupId: 'g-team',
          requests: <GroupJoinRequestDto>[
            GroupJoinRequestDto(
              userId: 'u-bob',
              username: 'bob',
              inviteId: 'i-1',
              requestedAt: 3,
            ),
          ],
        ),
      );
      await tester.pumpAndSettle();
      final approve = find.byKey(const Key('join-approve-bob'));
      await tester.ensureVisible(approve);
      await tester.pump();
      await tester.tap(approve);
      await tester.pump();

      final decide = fake.payloadsOf(ChatEvents.groupJoinDecide).single
          as GroupJoinDecidePayload;
      expect(decide.groupId, 'g-team');
      expect(decide.username, 'bob');
      expect(decide.approved, isTrue);
    });
  });

  group('profile quick view', () {
    testWidgets('block toggles device-local and report sends the enum reason', (
      tester,
    ) async {
      await pumpHost(
        tester,
        ProfileQuickViewSheet(controller: controller, username: 'alice'),
      );

      expect(find.byKey(const Key('profile-block-button')), findsOneWidget);
      await tester.tap(find.byKey(const Key('profile-block-button')));
      await tester.pump();
      expect(controller.isBlockedUser('alice'), isTrue);
      expect(find.text('Unblock'), findsOneWidget);

      await tester.tap(find.byKey(const Key('profile-block-button')));
      await tester.pump();
      expect(controller.isBlockedUser('alice'), isFalse);

      await tester.tap(find.byKey(const Key('profile-report-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('report-submit')), findsOneWidget);

      await tester.tap(find.byKey(const Key('report-reason-spam')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('report-submit')));
      await tester.pump();

      final report =
          fake.payloadsOf(ChatEvents.reportSend).single as ReportSendPayload;
      expect(report.kind, 'user');
      expect(report.target, 'alice');
      expect(report.reason, 'spam');
      expect(report.targetId, isNull);

      // The dialog auto-closes after the generic ack.
      await tester.pump(const Duration(milliseconds: 800));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('report-submit')), findsNothing);
    });
  });
}
