import 'json_utils.dart';

// ── Item 12.1/12.2: invite + join-request models ──
// Wire shapes from `backend/src/types.ts`. Key material never appears
// here — the server only ever sees `keyHash`.

/// Invite metadata echoed to moderators — never the key (hash or plain).
class GroupInviteDto {
  const GroupInviteDto({
    required this.inviteId,
    required this.createdAt,
    required this.expiresAt,
    required this.maxUses,
    required this.uses,
    required this.revoked,
    required this.approval,
  });

  factory GroupInviteDto.fromJson(Map<String, dynamic> json) {
    return GroupInviteDto(
      inviteId: readString(json['inviteId']),
      createdAt: readInt(json['createdAt']),
      expiresAt: readInt(json['expiresAt']),
      maxUses: readInt(json['maxUses']),
      uses: readInt(json['uses']),
      revoked: json['revoked'] == true,
      approval: json['approval'] == true,
    );
  }

  final String inviteId;
  final int createdAt;
  final int expiresAt;
  final int maxUses;
  final int uses;
  final bool revoked;
  final bool approval;

  /// 'active' | 'expired' | 'revoked' | 'exhausted' — derived, matching
  /// the web display logic.
  String get status {
    if (revoked) return 'revoked';
    if (uses >= maxUses) return 'exhausted';
    if (expiresAt <= DateTime.now().millisecondsSinceEpoch) return 'expired';
    return 'active';
  }
}

/// `group:invite:created` — the create ack (no key material).
class GroupInviteCreatedPayload {
  const GroupInviteCreatedPayload({
    required this.inviteId,
    required this.groupId,
    required this.expiresAt,
    required this.maxUses,
    required this.approval,
  });

  factory GroupInviteCreatedPayload.fromJson(Map<String, dynamic> json) {
    return GroupInviteCreatedPayload(
      inviteId: readString(json['inviteId']),
      groupId: readString(json['groupId']),
      expiresAt: readInt(json['expiresAt']),
      maxUses: readInt(json['maxUses']),
      approval: json['approval'] == true,
    );
  }

  final String inviteId;
  final String groupId;
  final int expiresAt;
  final int maxUses;
  final bool approval;
}

/// `group:invite:list:result`.
class GroupInviteListResultPayload {
  const GroupInviteListResultPayload({
    required this.groupId,
    required this.invites,
  });

  factory GroupInviteListResultPayload.fromJson(Map<String, dynamic> json) {
    return GroupInviteListResultPayload(
      groupId: readString(json['groupId']),
      invites: readList(
        json['invites'],
      ).map((entry) => GroupInviteDto.fromJson(asJsonMap(entry))).toList(),
    );
  }

  final String groupId;
  final List<GroupInviteDto> invites;
}

/// `group:joined` — paste-to-join outcome: 'member' or pending approval.
class GroupJoinResultPayload {
  const GroupJoinResultPayload({required this.groupId, required this.status});

  factory GroupJoinResultPayload.fromJson(Map<String, dynamic> json) {
    final raw = json['status'];
    return GroupJoinResultPayload(
      groupId: readString(json['groupId']),
      status: raw == 'pending' ? 'pending' : 'member',
    );
  }

  final String groupId;
  final String status;
}

/// `group:join:error` — distinct reasons map to distinct toasts.
class GroupJoinErrorPayload {
  const GroupJoinErrorPayload({required this.reason});

  factory GroupJoinErrorPayload.fromJson(Map<String, dynamic> json) {
    const reasons = <String>{
      'invalid_key',
      'expired',
      'revoked',
      'exhausted',
      'full',
      'rate_limited',
    };
    final raw = json['reason'];
    return GroupJoinErrorPayload(
      reason: raw is String && reasons.contains(raw) ? raw : 'invalid_key',
    );
  }

  final String reason;
}

/// `group:join:requested` — a member awaits moderator approval.
class GroupJoinRequestedPayload {
  const GroupJoinRequestedPayload({
    required this.groupId,
    required this.userId,
    required this.username,
    required this.inviteId,
  });

  factory GroupJoinRequestedPayload.fromJson(Map<String, dynamic> json) {
    return GroupJoinRequestedPayload(
      groupId: readString(json['groupId']),
      userId: readString(json['userId']),
      username: readString(json['username']),
      inviteId: readString(json['inviteId']),
    );
  }

  final String groupId;
  final String userId;
  final String username;
  final String inviteId;
}

/// One queued join request (moderator view).
class GroupJoinRequestDto {
  const GroupJoinRequestDto({
    required this.userId,
    required this.username,
    required this.inviteId,
    required this.requestedAt,
  });

  factory GroupJoinRequestDto.fromJson(Map<String, dynamic> json) {
    return GroupJoinRequestDto(
      userId: readString(json['userId']),
      username: readString(json['username']),
      inviteId: readString(json['inviteId']),
      requestedAt: readInt(json['requestedAt']),
    );
  }

  final String userId;
  final String username;
  final String inviteId;
  final int requestedAt;
}

/// `group:join:requests:result`.
class GroupJoinRequestsResultPayload {
  const GroupJoinRequestsResultPayload({
    required this.groupId,
    required this.requests,
  });

  factory GroupJoinRequestsResultPayload.fromJson(Map<String, dynamic> json) {
    return GroupJoinRequestsResultPayload(
      groupId: readString(json['groupId']),
      requests: readList(
        json['requests'],
      ).map((entry) => GroupJoinRequestDto.fromJson(asJsonMap(entry))).toList(),
    );
  }

  final String groupId;
  final List<GroupJoinRequestDto> requests;
}

/// `group:join:decided` — broadcast to the group when a join request is
/// resolved (the requester also gets their own `group:joined`).
class GroupJoinDecidedPayload {
  const GroupJoinDecidedPayload({required this.groupId, required this.approved});

  factory GroupJoinDecidedPayload.fromJson(Map<String, dynamic> json) {
    return GroupJoinDecidedPayload(
      groupId: readString(json['groupId']),
      approved: json['approved'] == true,
    );
  }

  final String groupId;
  final bool approved;
}

// ── Outbound payloads ─────────────────────────────────────────────────

/// `group:invite:create` — hash-only; the client builds the link itself.
class GroupInviteCreatePayload {
  const GroupInviteCreatePayload({
    required this.groupId,
    required this.keyHash,
    this.expiresMs,
    this.maxUses,
    this.approval,
  });

  final String groupId;
  final String keyHash;
  final int? expiresMs;
  final int? maxUses;
  final bool? approval;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'keyHash': keyHash,
    if (expiresMs != null) 'expiresMs': expiresMs,
    if (maxUses != null) 'maxUses': maxUses,
    if (approval != null) 'approval': approval,
  };
}

/// `group:invite:list` / `group:invite:revoke`.
class GroupInviteListPayload {
  const GroupInviteListPayload({required this.groupId});
  final String groupId;
  Map<String, dynamic> toJson() => <String, dynamic>{'groupId': groupId};
}

class GroupInviteRevokePayload {
  const GroupInviteRevokePayload({required this.groupId, required this.inviteId});
  final String groupId;
  final String inviteId;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'inviteId': inviteId,
  };
}

/// `group:join` — paste-to-join; hash-only on the wire.
class GroupJoinPayload {
  const GroupJoinPayload({required this.room, required this.keyHash});
  final String room;
  final String keyHash;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'room': room,
    'keyHash': keyHash,
  };
}

/// `group:join:requests` / `group:join:decide` — decide addresses the
/// request by `username` (backend contract).
class GroupJoinRequestsPayload {
  const GroupJoinRequestsPayload({required this.groupId});
  final String groupId;
  Map<String, dynamic> toJson() => <String, dynamic>{'groupId': groupId};
}

class GroupJoinDecidePayload {
  const GroupJoinDecidePayload({
    required this.groupId,
    required this.username,
    required this.approved,
  });
  final String groupId;
  final String username;
  final bool approved;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'username': username,
    'approved': approved,
  };
}

/// `group:member:role` — fixed roles, no self-promotion (server-checked).
class GroupRoleSetPayload {
  const GroupRoleSetPayload({
    required this.groupId,
    required this.username,
    required this.role,
  });
  final String groupId;
  final String username;
  final String role;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'username': username,
    'role': role,
  };
}

/// `group:announce:set`.
class GroupAnnounceSetPayload {
  const GroupAnnounceSetPayload({required this.groupId, required this.enabled});
  final String groupId;
  final bool enabled;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'enabled': enabled,
  };
}

/// `report:send` — enum reason only, no free text, no content.
class ReportSendPayload {
  const ReportSendPayload({
    required this.kind,
    required this.target,
    this.targetId,
    this.reason,
  });
  final String kind;
  final String target;
  final String? targetId;
  final String? reason;
  Map<String, dynamic> toJson() => <String, dynamic>{
    'kind': kind,
    'target': target,
    if (targetId != null) 'targetId': targetId,
    if (reason != null) 'reason': reason,
  };
}
