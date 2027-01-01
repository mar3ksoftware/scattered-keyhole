import '../models/group.dart';
import '../models/tier1.dart';

// ── Group metadata validation + full-state apply (spec A) ──
// Mirrors the server's Zod rules so invalid edits never reach the wire;
// extracted from the edit form for test coverage.

/// Frozen limits from the backend contract.
const int maxGroupNameLength = 50;
const int maxGroupDescriptionLength = 256;

// ── Item 15.2: self-destruct bounds (mirrors the backend constants) ──

/// Longest idle window the server accepts, in days.
const int maxSelfDestructIdleDays = 365;

/// Furthest self-destruct deadline the server accepts, from now.
const Duration selfDestructHorizon = Duration(days: 400);

/// Name 1..50 after trimming — same limits the server enforces.
bool isValidGroupName(String name) {
  final trimmed = name.trim();
  return trimmed.isNotEmpty && trimmed.length <= maxGroupNameLength;
}

/// Description 0..256: empty is fine, over-length is not.
bool isValidGroupDescription(String description) =>
    description.length <= maxGroupDescriptionLength;

/// Save stays disabled until both fields pass (spec A edit form).
bool canSaveGroupEdit(String name, String description) =>
    isValidGroupName(name) && isValidGroupDescription(description);

/// The create form only needs a valid name; the optional description may be
/// any length up to the cap and does not gate the submit button.
bool canCreateGroup(String name, String description) =>
    isValidGroupName(name) && isValidGroupDescription(description);

/// Full-state apply from `group:updated`: both fields travel together, so a
/// known group gets the pair replaced (other fields untouched) and an
/// unknown groupId leaves the list alone (returns the same instance).
List<GroupInfo> applyGroupUpdated(
  List<GroupInfo> groups,
  GroupUpdatedPayload update,
) {
  final index = groups.indexWhere((group) => group.groupId == update.groupId);
  if (index == -1) return groups;
  final current = groups[index];
  final next = List<GroupInfo>.of(groups);
  next[index] = current.copyWith(
    name: update.name,
    description: update.description,
    topology: update.topology,
    persistent: update.persistent ?? current.persistent,
  );
  return next;
}

/// Item 15.2: full-state self-destruct rule apply from
/// `group:selfdestruct:changed`. Both rule fields travel together, so a
/// known group gets them replaced (`null` clears a rule — rebuilt via the
/// constructor, since `copyWith` cannot unset) and an unknown groupId
/// returns the identical list (same contract as [applyGroupUpdated]).
List<GroupInfo> applyGroupSelfDestruct(
  List<GroupInfo> groups,
  GroupSelfDestructChangedPayload update,
) {
  final index = groups.indexWhere((group) => group.groupId == update.groupId);
  if (index == -1) return groups;
  final current = groups[index];
  final next = List<GroupInfo>.of(groups);
  next[index] = GroupInfo(
    groupId: current.groupId,
    name: current.name,
    members: current.members,
    createdBy: current.createdBy,
    createdAt: current.createdAt,
    description: current.description,
    disappearing: current.disappearing,
    persistent: current.persistent,
    topology: current.topology,
    announceOnly: current.announceOnly,
    destroyAt: update.destroyAt,
    idleDays: update.idleDays,
    lastActivityAt: current.lastActivityAt,
  );
  return next;
}

// ── Item 15.2: countdown chip + form parsing ──

/// Compact countdown for the header chip: the largest two non-zero units
/// (days+hours, hours+minutes, minutes, seconds). A passed deadline reads
/// `0s`.
String selfDestructCountdown(DateTime at, DateTime now) {
  final total = at.isBefore(now) ? 0 : at.difference(now).inSeconds;
  final days = total ~/ 86400;
  final hours = (total % 86400) ~/ 3600;
  final minutes = (total % 3600) ~/ 60;
  final seconds = total % 60;
  if (days > 0) return '${days}d ${hours}h';
  if (hours > 0) return '${hours}h ${minutes}m';
  if (minutes > 0) return '${minutes}m';
  return '${seconds}s';
}

/// Chip label + tooltip for the open room; `null` when no rule is active.
/// A fixed deadline outranks the idle window (it is the harder promise).
({String text, String title})? selfDestructChip(
  int? destroyAt,
  int? idleDays,
  DateTime now,
) {
  if (destroyAt != null) {
    final countdown = selfDestructCountdown(
      DateTime.fromMillisecondsSinceEpoch(destroyAt),
      now,
    );
    return (text: '🔥 $countdown', title: 'Room will self-destruct in $countdown');
  }
  if (idleDays != null && idleDays > 0) {
    return (
      text: '🔥 idle ${idleDays}d',
      title: 'Room will self-destruct after $idleDays idle days',
    );
  }
  return null;
}

/// Parses the edit form's self-destruct inputs into a wire patch:
/// `(destroyAt, idleDays)`, where `null` clears that rule. Returns `null`
/// when either input is invalid, so Apply stays disabled instead of
/// silently clearing a mistyped rule — the deadline must be a real future
/// time within the server's horizon, the idle window an integer of
/// 0 (clear) .. [maxSelfDestructIdleDays]. Empty inputs mean "clear".
(int?, int?)? parseSelfDestructForm({
  required DateTime? destroyAt,
  required String idleInput,
  required DateTime now,
}) {
  int? deadline;
  if (destroyAt != null) {
    if (!destroyAt.isAfter(now) || destroyAt.isAfter(now.add(selfDestructHorizon))) {
      return null;
    }
    deadline = destroyAt.millisecondsSinceEpoch;
  }

  int? idleDays;
  final raw = idleInput.trim();
  if (raw.isNotEmpty) {
    final days = int.tryParse(raw);
    if (days == null || days < 0 || days > maxSelfDestructIdleDays) return null;
    idleDays = days == 0 ? null : days;
  }

  return (deadline, idleDays);
}

/// Who may change this conversation's settings: admins in groups, either
/// participant in DMs (spec: the same admin concept as member add/remove).
bool isAdminOf(List<GroupInfo> groups, String? username, ConversationTarget target) {
  if (target.isDm) return true;
  if (username == null) return false;
  for (final group in groups) {
    if (group.groupId != target.groupId) continue;
    for (final member in group.members) {
      if (member.username == username) return member.isAdmin;
    }
    return false;
  }
  return false;
}
