// Item 15.2 (self-destruct rooms): pure rule parsing + full-state apply,
// the controller's wire contract for `group:selfdestruct:set` /
// `group:selfdestruct:changed` / `group:deleted`, and the moderator gate
// on the edit dialog's self-destruct section.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/net/chat_events.dart';
import 'package:scattered_keyhole/src/state/chat_controller.dart';
import 'package:scattered_keyhole/src/ui/widgets/edit_group_modal.dart';
import 'package:scattered_keyhole/src/utils/group_meta.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'ui_test_support.dart';

const _team = GroupInfo(
  groupId: 'g-team',
  name: 'Team',
  members: <GroupMember>[
    GroupMember(userId: 'u-alice', username: 'alice', isAdmin: true),
    GroupMember(userId: 'u-me', username: 'me', isAdmin: false),
  ],
  createdBy: 'u-alice',
  createdAt: 1000,
);

GroupSelfDestructChangedPayload changed({
  String groupId = 'g-team',
  int? destroyAt,
  int? idleDays,
}) {
  return GroupSelfDestructChangedPayload(
    groupId: groupId,
    destroyAt: destroyAt,
    idleDays: idleDays,
    u: 'alice',
    timestamp: 1700000000000,
  );
}

void main() {
  group('rule apply', () {
    test('both rules replace on the known group and the rest is preserved', () {
      final next = applyGroupSelfDestruct(
        const [_team],
        changed(destroyAt: 1700000000000, idleDays: 7),
      );
      expect(next, isNot(same(const [_team])));
      expect(next.single.destroyAt, 1700000000000);
      expect(next.single.idleDays, 7);
      expect(next.single.name, 'Team');
      expect(next.single.members, _team.members);
    });

    test('explicit nulls clear the rules', () {
      const armed = GroupInfo(
        groupId: 'g-team',
        name: 'Team',
        members: <GroupMember>[],
        createdBy: 'u-alice',
        createdAt: 1000,
        destroyAt: 1700000000000,
        idleDays: 3,
      );
      final next = applyGroupSelfDestruct(const [armed], changed());
      expect(next.single.destroyAt, isNull);
      expect(next.single.idleDays, isNull);
    });

    test('an unknown group returns the identical list', () {
      const input = [_team];
      expect(
        applyGroupSelfDestruct(input, changed(groupId: 'ghost', idleDays: 5)),
        same(input),
      );
    });
  });

  group('countdown + chip', () {
    final now = DateTime.fromMillisecondsSinceEpoch(1700000000000);

    test('formats the largest two non-zero units', () {
      expect(
        selfDestructCountdown(now.add(const Duration(days: 90, hours: 1)), now),
        '90d 1h',
      );
      expect(
        selfDestructCountdown(now.add(const Duration(hours: 5, minutes: 10)), now),
        '5h 10m',
      );
      expect(selfDestructCountdown(now.add(const Duration(minutes: 45)), now), '45m');
      expect(selfDestructCountdown(now.add(const Duration(seconds: 30)), now), '30s');
      expect(selfDestructCountdown(now.subtract(const Duration(seconds: 5)), now), '0s');
    });

    test('a deadline outranks the idle window; no rules means no chip', () {
      final both = selfDestructChip(
        now.add(const Duration(days: 1)).millisecondsSinceEpoch,
        7,
        now,
      );
      expect(both?.text, '🔥 1d 0h');
      expect(both?.title, 'Room will self-destruct in 1d 0h');

      final idleOnly = selfDestructChip(null, 7, now);
      expect(idleOnly?.text, '🔥 idle 7d');
      expect(idleOnly?.title, 'Room will self-destruct after 7 idle days');

      expect(selfDestructChip(null, null, now), isNull);
      expect(selfDestructChip(null, 0, now), isNull, reason: '0 is off');
    });
  });

  group('form parse', () {
    final now = DateTime.fromMillisecondsSinceEpoch(1700000000000);

    test('empty inputs clear both rules', () {
      expect(
        parseSelfDestructForm(destroyAt: null, idleInput: '', now: now),
        (null, null),
      );
    });

    test('valid inputs parse to wire values; idle 0 reads as a clear', () {
      final future = now.add(const Duration(days: 1));
      final patch = parseSelfDestructForm(
        destroyAt: future,
        idleInput: '7',
        now: now,
      );
      expect(patch?.$1, future.millisecondsSinceEpoch);
      expect(patch?.$2, 7);
      expect(
        parseSelfDestructForm(destroyAt: null, idleInput: '0', now: now)?.$2,
        isNull,
      );
    });

    test('a past deadline, a too-far deadline and bad idle never clear', () {
      expect(
        parseSelfDestructForm(
          destroyAt: now.subtract(const Duration(minutes: 1)),
          idleInput: '',
          now: now,
        ),
        isNull,
      );
      expect(
        parseSelfDestructForm(
          destroyAt: now.add(selfDestructHorizon + const Duration(days: 1)),
          idleInput: '',
          now: now,
        ),
        isNull,
      );
      expect(parseSelfDestructForm(destroyAt: null, idleInput: '400', now: now), isNull);
      expect(parseSelfDestructForm(destroyAt: null, idleInput: '1.5', now: now), isNull);
      expect(parseSelfDestructForm(destroyAt: null, idleInput: '-1', now: now), isNull);
      expect(parseSelfDestructForm(destroyAt: null, idleInput: 'abc', now: now), isNull);
    });
  });

  group('controller', () {
    late FakeSocketService fake;
    late ChatController controller;

    setUp(() {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      fake = FakeSocketService();
      controller = makeController(fake);
      signIn(fake);
    });

    tearDown(() => controller.dispose());

    test('setGroupSelfDestruct always sends both rule fields', () {
      controller.setGroupSelfDestruct(
        'g-team',
        destroyAt: 1700000000000,
        idleDays: 7,
      );
      final set = fake.payloadsOf(ChatEvents.groupSelfDestructSet).single
          as GroupSelfDestructSetPayload;
      expect(set.groupId, 'g-team');
      expect(set.destroyAt, 1700000000000);
      expect(set.idleDays, 7);
      expect(set.toJson().keys, containsAll(<String>['groupId', 'destroyAt', 'idleDays']));

      // Clearing travels as explicit nulls, not missing keys — that is how
      // the server distinguishes "leave alone" from "drop this rule".
      controller.setGroupSelfDestruct('g-team');
      final clear = fake.payloadsOf(ChatEvents.groupSelfDestructSet).last
          as GroupSelfDestructSetPayload;
      expect(clear.toJson().containsKey('destroyAt'), isTrue);
      expect(clear.toJson()['destroyAt'], isNull);
      expect(clear.toJson().containsKey('idleDays'), isTrue);
      expect(clear.toJson()['idleDays'], isNull);
    });

    test('group:selfdestruct:changed applies both rules to the room', () {
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[_team]);
      fake.fire(
        ChatEvents.groupSelfDestructChanged,
        changed(destroyAt: 1700000000000, idleDays: 7),
      );
      expect(controller.groups.single.destroyAt, 1700000000000);
      expect(controller.groups.single.idleDays, 7);

      fake.fire(ChatEvents.groupSelfDestructChanged, changed());
      expect(controller.groups.single.destroyAt, isNull);
      expect(controller.groups.single.idleDays, isNull);
    });

    test('group:selfdestruct:changed for an unknown room is ignored', () {
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[_team]);
      fake.fire(
        ChatEvents.groupSelfDestructChanged,
        changed(groupId: 'ghost', idleDays: 5),
      );
      expect(controller.groups.single.idleDays, isNull);
    });

    test('group:deleted drops the room, its tally and the selection', () {
      fake.fire(ChatEvents.activeGroups, <GroupInfo>[_team]);
      fake.fire(
        ChatEvents.groupKickTally,
        const KickTally(
          groupId: 'g-team',
          username: 'bob',
          votes: <String>['alice'],
          required: 2,
          status: 'active',
          expiresAt: 1700000000000,
        ),
      );
      controller.selectGroup('g-team');
      expect(controller.selectedGroup, 'g-team');

      fake.fire(
        ChatEvents.groupDeleted,
        const GroupDeletedPayload(
          groupId: 'g-team',
          reason: 'selfdestruct',
          timestamp: 1700000000001,
        ),
      );
      expect(controller.groups, isEmpty);
      expect(controller.kickTallyFor('g-team'), isNull);
      expect(controller.selectedGroup, isNull);
      expect(controller.error, 'Team has self-destructed.');

      // A room we never knew is a quiet no-op (nothing to drop).
      fake.fire(
        ChatEvents.groupDeleted,
        const GroupDeletedPayload(
          groupId: 'ghost',
          reason: 'selfdestruct',
          timestamp: 1700000000002,
        ),
      );
      expect(controller.groups, isEmpty);
    });
  });

  group('edit dialog', () {
    testWidgets('the self-destruct section is moderator-only', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: EditGroupModal(group: _team, onSave: _save, onClose: _noop),
          ),
        ),
      );
      expect(find.byKey(const Key('self-destruct-title')), findsNothing);
      expect(find.byKey(const Key('edit-group-name')), findsOneWidget);
      expect(find.widgetWithText(ElevatedButton, 'Save'), findsOneWidget);

      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: EditGroupModal(
              group: _team,
              onSave: _save,
              onClose: _noop,
              canEditDetails: false,
              canSetSelfDestruct: true,
              onApplySelfDestruct: _apply,
            ),
          ),
        ),
      );
      expect(find.byKey(const Key('self-destruct-title')), findsOneWidget);
      expect(find.byKey(const Key('self-destruct-deadline')), findsOneWidget);
      expect(find.byKey(const Key('self-destruct-idle')), findsOneWidget);
      expect(find.widgetWithText(ElevatedButton, 'Apply self-destruct'), findsOneWidget);
      // Moderators get the rules only — no details editor, no Save.
      expect(find.byKey(const Key('edit-group-name')), findsNothing);
      expect(find.widgetWithText(ElevatedButton, 'Save'), findsNothing);
    });

    testWidgets('Apply stays disabled on a past deadline', (tester) async {
      final past = DateTime.now().subtract(const Duration(minutes: 5));
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: EditGroupModal(
              group: GroupInfo(
                groupId: 'g-team',
                name: 'Team',
                members: const <GroupMember>[],
                createdBy: 'u-alice',
                createdAt: 1000,
                destroyAt: past.millisecondsSinceEpoch,
              ),
              onSave: _save,
              onClose: _noop,
              canSetSelfDestruct: true,
              onApplySelfDestruct: _apply,
            ),
          ),
        ),
      );
      final apply = tester.widget<ElevatedButton>(
        find.widgetWithText(ElevatedButton, 'Apply self-destruct'),
      );
      expect(apply.onPressed, isNull);
      expect(find.byKey(const Key('self-destruct-hint')), findsOneWidget);
    });

    testWidgets('a valid rule enables Apply and reports both fields', (tester) async {
      int? appliedDestroyAt;
      int? appliedIdleDays;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: EditGroupModal(
              group: _team,
              onSave: _save,
              onClose: _noop,
              canSetSelfDestruct: true,
              onApplySelfDestruct: (destroyAt, idleDays) {
                appliedDestroyAt = destroyAt;
                appliedIdleDays = idleDays;
              },
            ),
          ),
        ),
      );
      await tester.enterText(find.byKey(const Key('self-destruct-idle')), '7');
      await tester.pump();

      final apply = tester.widget<ElevatedButton>(
        find.widgetWithText(ElevatedButton, 'Apply self-destruct'),
      );
      expect(apply.onPressed, isNotNull);
      await tester.tap(find.widgetWithText(ElevatedButton, 'Apply self-destruct'));
      expect(appliedDestroyAt, isNull, reason: 'no deadline was picked');
      expect(appliedIdleDays, 7);
    });
  });
}

void _noop() {}

void _save(String name, String description) {}

void _apply(int? destroyAt, int? idleDays) {}
