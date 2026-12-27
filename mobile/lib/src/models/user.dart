import 'json_utils.dart';

/// A user currently attached to the backend registry.
///
/// Mirrors `UserInfo` from `backend/src/types.ts`.
class UserInfo {
  const UserInfo({
    required this.userId,
    required this.username,
    required this.socketId,
    required this.joinedAt,
    this.lastActiveAt,
    this.displayName,
    this.status,
  });

  factory UserInfo.fromJson(Map<String, dynamic> json) {
    return UserInfo(
      userId: readString(json['userId']),
      username: readString(json['username']),
      socketId: readString(json['socketId']),
      joinedAt: readInt(json['joinedAt']),
      lastActiveAt: json['lastActiveAt'] is int
          ? json['lastActiveAt'] as int
          : null,
      displayName: json['displayName'] is String
          ? json['displayName'] as String
          : null,
      status: json['status'] is String ? json['status'] as String : null,
    );
  }

  /// Branded `UserId` on the backend; a plain string on the wire.
  final String userId;
  final String username;
  final String socketId;

  /// Unix epoch milliseconds.
  final int joinedAt;

  /// Last time the server saw activity from this user's socket (stamped on
  /// by the server; absent falls back to [joinedAt]).
  final int? lastActiveAt;

  /// Optional profile display name (`profile:updated` / relayed messages).
  final String? displayName;

  /// Optional profile status text.
  final String? status;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'userId': userId,
    'username': username,
    'socketId': socketId,
    'joinedAt': joinedAt,
    if (lastActiveAt != null) 'lastActiveAt': lastActiveAt,
    if (displayName != null) 'displayName': displayName,
    if (status != null) 'status': status,
  };

  UserInfo copyWith({
    String? userId,
    String? username,
    String? socketId,
    int? joinedAt,
    String? displayName,
    String? status,
  }) {
    return UserInfo(
      userId: userId ?? this.userId,
      username: username ?? this.username,
      socketId: socketId ?? this.socketId,
      joinedAt: joinedAt ?? this.joinedAt,
      displayName: displayName ?? this.displayName,
      status: status ?? this.status,
    );
  }

  @override
  bool operator ==(Object other) {
    return other is UserInfo &&
        other.userId == userId &&
        other.username == username &&
        other.socketId == socketId &&
        other.joinedAt == joinedAt &&
        other.displayName == displayName &&
        other.status == status;
  }

  @override
  int get hashCode =>
      Object.hash(userId, username, socketId, joinedAt, displayName, status);

  @override
  String toString() => 'UserInfo($username, $userId)';
}

/// The locally authenticated identity.
///
/// Corresponds to `state.user` in the web client. `isGuest` is a client-side
/// flag because guest joins never create an account.
class ActiveUser {
  const ActiveUser({
    required this.userId,
    required this.username,
    required this.isGuest,
  });

  final String userId;
  final String username;
  final bool isGuest;

  ActiveUser copyWith({String? userId, String? username, bool? isGuest}) {
    return ActiveUser(
      userId: userId ?? this.userId,
      username: username ?? this.username,
      isGuest: isGuest ?? this.isGuest,
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
    'userId': userId,
    'username': username,
    'isGuest': isGuest,
  };

  @override
  bool operator ==(Object other) {
    return other is ActiveUser &&
        other.userId == userId &&
        other.username == username &&
        other.isGuest == isGuest;
  }

  @override
  int get hashCode => Object.hash(userId, username, isGuest);

  @override
  String toString() => 'ActiveUser($username, isGuest: $isGuest)';
}

/// Outbound `user:join` payload. Item 14: optional `deviceId`/`name`
/// create this device's self row (omitted for legacy servers).
class UserJoinPayload {
  const UserJoinPayload({required this.username, this.deviceId, this.name});

  factory UserJoinPayload.fromJson(Map<String, dynamic> json) {
    return UserJoinPayload(
      username: readString(json['username']),
      deviceId: readNullableString(json['deviceId']),
      name: readNullableString(json['name']),
    );
  }

  final String username;
  final String? deviceId;
  final String? name;

  Map<String, dynamic> toJson() {
    final json = <String, dynamic>{'username': username};
    final device = deviceId;
    if (device != null && device.isNotEmpty) {
      json['deviceId'] = device;
    }
    final deviceName = name;
    if (deviceName != null && deviceName.isNotEmpty) {
      json['name'] = deviceName;
    }
    return json;
  }
}

/// Inbound `user:left` payload.
class UserLeftPayload {
  const UserLeftPayload({required this.userId, required this.username});

  factory UserLeftPayload.fromJson(Map<String, dynamic> json) {
    return UserLeftPayload(
      userId: readString(json['userId']),
      username: readString(json['username']),
    );
  }

  final String userId;
  final String username;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'userId': userId,
    'username': username,
  };
}

/// Server `presence:update` payload — one user's socket became active again.
class PresenceUpdatePayload {
  const PresenceUpdatePayload({required this.userId, required this.lastActiveAt});

  factory PresenceUpdatePayload.fromJson(Map<String, dynamic> json) {
    return PresenceUpdatePayload(
      userId: readString(json['userId']),
      lastActiveAt: readInt(json['lastActiveAt']),
    );
  }

  final String userId;

  /// Unix epoch milliseconds of the user's latest activity.
  final int lastActiveAt;
}
