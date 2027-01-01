import 'message.dart';
import 'group_call.dart';
import 'json_utils.dart';

/// A member entry inside a [GroupInfo].
class GroupMember {
  const GroupMember({
    required this.userId,
    required this.username,
    required this.isAdmin,
    this.displayName,
    this.role,
  });

  factory GroupMember.fromJson(Map<String, dynamic> json) {
    return GroupMember(
      userId: readString(json['userId']),
      username: readString(json['username']),
      isAdmin: readBool(json['isAdmin']),
      displayName: json['displayName'] is String
          ? json['displayName'] as String
          : null,
      // Item 12.2: fixed roles; older servers omit the field (derived at
      // the GroupInfo level from creator/isAdmin instead).
      role: json['role'] is String ? json['role'] as String : null,
    );
  }

  final String userId;
  final String username;
  final bool isAdmin;

  /// Optional profile display name; falls back to [username] when absent.
  final String? displayName;

  /// Item 12.2: `'owner' | 'admin' | 'moderator' | 'member'`, null on
  /// pre-item-12 servers (derive from creator / [isAdmin] instead).
  final String? role;

  String get displayNameOrUsername => displayName ?? username;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'userId': userId,
    'username': username,
    'isAdmin': isAdmin,
    if (displayName != null) 'displayName': displayName,
    if (role != null) 'role': role,
  };

  @override
  bool operator ==(Object other) {
    return other is GroupMember &&
        other.userId == userId &&
        other.username == username &&
        other.isAdmin == isAdmin &&
        other.displayName == displayName &&
        other.role == role;
  }

  @override
  int get hashCode => Object.hash(userId, username, isAdmin, displayName, role);
}

/// Mirrors `GroupInfo` from the backend contract.
class GroupInfo {
  const GroupInfo({
    required this.groupId,
    required this.name,
    required this.members,
    required this.createdBy,
    required this.createdAt,
    this.description = '',
    this.disappearing = 0,
    this.persistent = false,
    this.topology = CallTopology.mesh,
    this.announceOnly = false,
    this.destroyAt,
    this.idleDays,
    this.lastActivityAt,
  });

  factory GroupInfo.fromJson(Map<String, dynamic> json) {
    return GroupInfo(
      groupId: readString(json['groupId']),
      name: readString(json['name']),
      members: readList(
        json['members'],
      ).map((entry) => GroupMember.fromJson(asJsonMap(entry))).toList(),
      createdBy: readString(json['createdBy']),
      createdAt: readInt(json['createdAt']),
      description: json['description'] is String
          ? json['description'] as String
          : '',
      disappearing: readInt(json['disappearing']),
      persistent: json['persistent'] == true,
      topology: CallTopology.normalize(json['topology']),
      announceOnly: json['announceOnly'] == true,
      // Item 15.2: self-destruct rules; absent on older servers.
      destroyAt: json['destroyAt'] is num
          ? (json['destroyAt'] as num).toInt()
          : null,
      idleDays: json['idleDays'] is num
          ? (json['idleDays'] as num).toInt()
          : null,
      lastActivityAt: json['lastActivityAt'] is num
          ? (json['lastActivityAt'] as num).toInt()
          : null,
    );
  }

  final String groupId;
  final String name;
  final List<GroupMember> members;
  final String createdBy;
  final int createdAt;

  /// Optional group description (spec A); empty when never set.
  final String description;

  /// Disappearing-message timer in seconds for the whole group; 0 is off.
  final int disappearing;

  /// Whether messages in this room persist across server restarts (Tier-7).
  final bool persistent;

  /// Per-room call topology: [CallTopology.mesh] (default) or
  /// [CallTopology.sfu]. Older servers omit it and normalise to mesh.
  final String topology;

  /// Item 12.3: announce channel — only owner/admin may post when set.
  final bool announceOnly;

  /// Item 15.2: fixed self-destruct deadline (epoch ms); null = no rule.
  final int? destroyAt;

  /// Item 15.2: destroy after this many idle days; null = no rule.
  final int? idleDays;

  /// Item 15.2: last time a member spoke (epoch ms); drives the idle rule.
  final int? lastActivityAt;

  List<String> get memberUsernames =>
      members.map((member) => member.username).toList(growable: false);

  bool hasMember(String username) =>
      members.any((member) => member.username == username);

  bool isAdmin(String? username) =>
      username != null &&
      members.any((member) => member.username == username && member.isAdmin);

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'name': name,
    'members': members.map((member) => member.toJson()).toList(),
    'createdBy': createdBy,
    'createdAt': createdAt,
    'description': description,
    'disappearing': disappearing,
    'persistent': persistent,
    'topology': topology,
    'announceOnly': announceOnly,
    if (destroyAt != null) 'destroyAt': destroyAt,
    if (idleDays != null) 'idleDays': idleDays,
    if (lastActivityAt != null) 'lastActivityAt': lastActivityAt,
  };

  GroupInfo copyWith({
    String? groupId,
    String? name,
    List<GroupMember>? members,
    String? createdBy,
    int? createdAt,
    String? description,
    int? disappearing,
    bool? persistent,
    String? topology,
    bool? announceOnly,
    int? destroyAt,
    int? idleDays,
    int? lastActivityAt,
  }) {
    return GroupInfo(
      groupId: groupId ?? this.groupId,
      name: name ?? this.name,
      members: members ?? this.members,
      createdBy: createdBy ?? this.createdBy,
      createdAt: createdAt ?? this.createdAt,
      description: description ?? this.description,
      disappearing: disappearing ?? this.disappearing,
      persistent: persistent ?? this.persistent,
      topology: topology ?? this.topology,
      announceOnly: announceOnly ?? this.announceOnly,
      // Item 15.2: rules ride along unchanged — `??` cannot clear them,
      // so apply helpers rebuild via the constructor when a rule is dropped.
      destroyAt: destroyAt ?? this.destroyAt,
      idleDays: idleDays ?? this.idleDays,
      lastActivityAt: lastActivityAt ?? this.lastActivityAt,
    );
  }

  @override
  bool operator ==(Object other) {
    return other is GroupInfo &&
        other.groupId == groupId &&
        other.name == name &&
        other.createdBy == createdBy &&
        other.createdAt == createdAt &&
        other.description == description &&
        other.disappearing == disappearing &&
        other.persistent == persistent &&
        other.topology == topology &&
        other.announceOnly == announceOnly &&
        other.destroyAt == destroyAt &&
        other.idleDays == idleDays &&
        other.lastActivityAt == lastActivityAt &&
        _membersEqual(other.members, members);
  }

  static bool _membersEqual(List<GroupMember> a, List<GroupMember> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  @override
  int get hashCode => Object.hash(
    groupId,
    name,
    createdBy,
    createdAt,
    description,
    disappearing,
    persistent,
    topology,
    announceOnly,
    destroyAt,
    idleDays,
    lastActivityAt,
    Object.hashAll(members),
  );
}

/// Item 12.2: effective role of [username] in [group] — prefers the wire
/// `role` field and falls back to creator/admin derivation for older
/// servers. Returns `null` for non-members.
String? groupRoleOf(GroupInfo group, String? username) {
  if (username == null) return null;
  final member = group.members.firstWhere(
    (entry) => entry.username == username,
    orElse: () => const GroupMember(
      userId: '',
      username: '',
      isAdmin: false,
    ),
  );
  if (member.username.isEmpty) return null;
  final role = member.role;
  if (role != null) return role;
  // `createdBy` carries the owner's userId on the wire.
  if (member.userId == group.createdBy) return 'owner';
  return member.isAdmin ? 'admin' : 'member';
}

/// Whether [username] is at least [minimum] in [group]
/// (`member < moderator < admin < owner`).
bool groupRoleAtLeast(GroupInfo group, String? username, String minimum) {
  const order = <String, int>{'member': 0, 'moderator': 1, 'admin': 2, 'owner': 3};
  final role = groupRoleOf(group, username);
  if (role == null) return false;
  return (order[role] ?? -1) >= (order[minimum] ?? 99);
}

/// Outbound `group:create` payload.
class GroupCreatePayload {
  const GroupCreatePayload({
    required this.name,
    required this.members,
    this.description = '',
    this.persistent = false,
    this.topology = CallTopology.mesh,
  });

  factory GroupCreatePayload.fromJson(Map<String, dynamic> json) {
    return GroupCreatePayload(
      name: readString(json['name']),
      members: readList(
        json['members'],
      ).map((entry) => readString(entry)).toList(),
      description: json['description'] is String
          ? json['description'] as String
          : '',
      persistent: json['persistent'] == true,
      topology: CallTopology.normalize(json['topology']),
    );
  }

  final String name;
  final List<String> members;

  /// Optional description (spec A); omitted from the wire when empty.
  final String description;

  /// Whether messages in this room persist across server restarts (Tier-7).
  final bool persistent;

  /// Initial call topology; omitted from the wire when mesh (server default).
  final String topology;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'name': name,
    'members': members,
    if (description.isNotEmpty) 'description': description,
    if (persistent) 'persistent': true,
    if (topology == CallTopology.sfu) 'topology': topology,
  };
}

/// Targets one user inside a group — the payload of `group:member:add`,
/// `group:member:remove` and `group:kick:vote`.
class GroupTargetPayload {
  const GroupTargetPayload({required this.groupId, required this.username});

  factory GroupTargetPayload.fromJson(Map<String, dynamic> json) {
    return GroupTargetPayload(
      groupId: readString(json['groupId']),
      username: readString(json['username']),
    );
  }

  final String groupId;
  final String username;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'username': username,
  };

  @override
  bool operator ==(Object other) {
    return other is GroupTargetPayload &&
        other.groupId == groupId &&
        other.username == username;
  }

  @override
  int get hashCode => Object.hash(groupId, username);
}

/// `group:member:removed` — sent only to the removed user. [reason] is
/// `'removed'` for an admin remove and `'kicked'` for a vote kick.
class GroupMemberRemovedPayload {
  const GroupMemberRemovedPayload({
    required this.groupId,
    required this.username,
    required this.reason,
  });

  factory GroupMemberRemovedPayload.fromJson(Map<String, dynamic> json) {
    return GroupMemberRemovedPayload(
      groupId: readString(json['groupId']),
      username: readString(json['username']),
      reason: readString(json['reason']),
    );
  }

  final String groupId;
  final String username;
  final String reason;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'username': username,
    'reason': reason,
  };

  @override
  bool operator ==(Object other) {
    return other is GroupMemberRemovedPayload &&
        other.groupId == groupId &&
        other.username == username &&
        other.reason == reason;
  }

  @override
  int get hashCode => Object.hash(groupId, username, reason);
}

/// `group:kick:tally` — the current vote-kick state for one group.
/// [status] is `'active'`, `'passed'` or `'expired'`.
class KickTally {
  const KickTally({
    required this.groupId,
    required this.username,
    required this.votes,
    required this.required,
    required this.status,
    required this.expiresAt,
  });

  factory KickTally.fromJson(Map<String, dynamic> json) {
    return KickTally(
      groupId: readString(json['groupId']),
      username: readString(json['username']),
      votes: readList(
        json['votes'],
      ).map((entry) => readString(entry)).toList(),
      required: readInt(json['required']),
      status: readString(json['status']),
      expiresAt: readInt(json['expiresAt']),
    );
  }

  final String groupId;
  final String username;
  final List<String> votes;
  final int required;
  final String status;
  final int expiresAt;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'username': username,
    'votes': votes,
    'required': required,
    'status': status,
    'expiresAt': expiresAt,
  };

  @override
  bool operator ==(Object other) {
    return other is KickTally &&
        other.groupId == groupId &&
        other.username == username &&
        other.required == required &&
        other.status == status &&
        other.expiresAt == expiresAt &&
        _votesEqual(other.votes, votes);
  }

  static bool _votesEqual(List<String> a, List<String> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  @override
  int get hashCode => Object.hash(
    groupId,
    username,
    required,
    status,
    expiresAt,
    Object.hashAll(votes),
  );
}

/// Outbound `group:update` payload — both fields optional; only the ones
/// present are applied server-side (spec A).
class GroupUpdatePayload {
  const GroupUpdatePayload({required this.groupId, this.name, this.description});

  factory GroupUpdatePayload.fromJson(Map<String, dynamic> json) {
    return GroupUpdatePayload(
      groupId: readString(json['groupId']),
      name: json['name'] is String ? json['name'] as String : null,
      description: json['description'] is String
          ? json['description'] as String
          : null,
    );
  }

  final String groupId;
  final String? name;
  final String? description;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    if (name != null) 'name': name,
    if (description != null) 'description': description,
  };
}

/// Inbound `group:updated` relay — the full group state after an apply.
class GroupUpdatedPayload {
  const GroupUpdatedPayload({
    required this.groupId,
    required this.name,
    required this.description,
    required this.u,
    required this.timestamp,
    this.topology,
    this.persistent,
  });
 
  factory GroupUpdatedPayload.fromJson(Map<String, dynamic> json) {
    return GroupUpdatedPayload(
      groupId: readString(json['groupId']),
      name: readString(json['name']),
      description: json['description'] is String
          ? json['description'] as String
          : '',
      u: readString(json['u']),
      timestamp: readInt(json['timestamp']),
      topology: json['topology'] is String
          ? CallTopology.normalize(json['topology'])
          : null,
      persistent: json['persistent'] is bool ? json['persistent'] as bool : null,
    );
  }

  final String groupId;
  final String name;
  final String description;

  /// Username of the admin who made the change.
  final String u;
  final int timestamp;

  /// Optional new topology; absent on older servers (keep the current one).
  final String? topology;

  /// Optional new persistence flag; absent on older servers (keep current).
  final bool? persistent;
}

/// Outbound `group:selfdestruct:set` (Item 15.2) — moderator-only. Both
/// rule fields always travel together (full state, like the web client);
/// `null` clears that rule. The server rejects an all-empty patch.
class GroupSelfDestructSetPayload {
  const GroupSelfDestructSetPayload({
    required this.groupId,
    required this.destroyAt,
    required this.idleDays,
  });

  factory GroupSelfDestructSetPayload.fromJson(Map<String, dynamic> json) {
    return GroupSelfDestructSetPayload(
      groupId: readString(json['groupId']),
      destroyAt: json['destroyAt'] is num
          ? (json['destroyAt'] as num).toInt()
          : null,
      idleDays: json['idleDays'] is num
          ? (json['idleDays'] as num).toInt()
          : null,
    );
  }

  final String groupId;
  final int? destroyAt;
  final int? idleDays;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'groupId': groupId,
        // Always both keys: explicit null is how a rule is cleared.
        'destroyAt': destroyAt,
        'idleDays': idleDays,
      };
}

/// Inbound `group:selfdestruct:changed` — both rules replaced on every
/// member's copy of the group (spec: full state, actor included).
class GroupSelfDestructChangedPayload {
  const GroupSelfDestructChangedPayload({
    required this.groupId,
    required this.destroyAt,
    required this.idleDays,
    required this.u,
    required this.timestamp,
  });

  factory GroupSelfDestructChangedPayload.fromJson(Map<String, dynamic> json) {
    return GroupSelfDestructChangedPayload(
      groupId: readString(json['groupId']),
      destroyAt: json['destroyAt'] is num
          ? (json['destroyAt'] as num).toInt()
          : null,
      idleDays: json['idleDays'] is num
          ? (json['idleDays'] as num).toInt()
          : null,
      u: readString(json['u']),
      timestamp: readInt(json['timestamp']),
    );
  }

  final String groupId;
  final int? destroyAt;
  final int? idleDays;

  /// Username of the moderator who changed the rules.
  final String u;
  final int timestamp;
}

/// Inbound `group:deleted` — the sweeper purged the room; drop every
/// local trace of it (messages, unread, pin, tallies, invites).
class GroupDeletedPayload {
  const GroupDeletedPayload({
    required this.groupId,
    required this.reason,
    required this.timestamp,
  });

  factory GroupDeletedPayload.fromJson(Map<String, dynamic> json) {
    return GroupDeletedPayload(
      groupId: readString(json['groupId']),
      reason: json['reason'] is String ? json['reason'] as String : '',
      timestamp: readInt(json['timestamp']),
    );
  }

  final String groupId;
  final String reason;
  final int timestamp;
}

/// Outbound `group:persistent:set` — admin-only persistence toggle.
class GroupPersistentPayload {
  const GroupPersistentPayload({required this.groupId, required this.persistent});

  factory GroupPersistentPayload.fromJson(Map<String, dynamic> json) {
    return GroupPersistentPayload(
      groupId: readString(json['groupId']),
      persistent: json['persistent'] == true,
    );
  }

  final String groupId;
  final bool persistent;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'groupId': groupId,
        'persistent': persistent,
      };
}

/// Outbound `group:history` — request stored messages since a cursor.
class GroupHistoryPayload {
  const GroupHistoryPayload({required this.groupId, this.since});

  factory GroupHistoryPayload.fromJson(Map<String, dynamic> json) {
    return GroupHistoryPayload(
      groupId: readString(json['groupId']),
      since: json['since'] is int ? json['since'] as int : null,
    );
  }

  final String groupId;
  final int? since;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'groupId': groupId,
        if (since != null) 'since': since,
      };
}

/// Inbound `group:history:result`.
class GroupHistoryResultPayload {
  const GroupHistoryResultPayload({required this.groupId, required this.messages});

  factory GroupHistoryResultPayload.fromJson(Map<String, dynamic> json) {
    return GroupHistoryResultPayload(
      groupId: readString(json['groupId']),
      messages: readList(json['messages'])
          .map((entry) => GroupMessage.fromJson(asJsonMap(entry)))
          .toList(),
    );
  }

  final String groupId;
  final List<GroupMessage> messages;
}
