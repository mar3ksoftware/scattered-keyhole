import 'errors.dart';
import 'json_utils.dart';

/// Shared shape for `user:register` and `user:login`.
///
/// The backend's Zod schemas are `strictObject`s, so `pin` must be omitted
/// entirely when it is not set rather than sent as `null`. Item 14: the
/// optional `deviceId`/`name` identify this browser/phone as a self row
/// (multi-session inventory); omitted for legacy servers.
class AuthPayload {
  const AuthPayload({
    required this.username,
    required this.password,
    this.pin,
    this.deviceId,
    this.name,
  });

  final String username;
  final String password;
  final String? pin;
  final String? deviceId;
  final String? name;

  Map<String, dynamic> toJson() {
    final json = <String, dynamic>{
      'username': username,
      'password': password,
    };
    final value = pin;
    if (value != null && value.isNotEmpty) {
      json['pin'] = value;
    }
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

  AuthPayload copyWith({
    String? username,
    String? password,
    String? pin,
    String? deviceId,
    String? name,
  }) {
    return AuthPayload(
      username: username ?? this.username,
      password: password ?? this.password,
      pin: pin ?? this.pin,
      deviceId: deviceId ?? this.deviceId,
      name: name ?? this.name,
    );
  }

  @override
  bool operator ==(Object other) {
    return other is AuthPayload &&
        other.username == username &&
        other.password == password &&
        other.pin == pin &&
        other.deviceId == deviceId &&
        other.name == name;
  }

  @override
  int get hashCode => Object.hash(username, password, pin, deviceId, name);
}

/// Outbound `user:register` payload.
class RegisterPayload extends AuthPayload {
  const RegisterPayload({
    required super.username,
    required super.password,
    super.pin,
    super.deviceId,
    super.name,
  });

  factory RegisterPayload.fromJson(Map<String, dynamic> json) {
    return RegisterPayload(
      username: readString(json['username']),
      password: readString(json['password']),
      pin: readNullableString(json['pin']),
      deviceId: readNullableString(json['deviceId']),
      name: readNullableString(json['name']),
    );
  }
}

/// Outbound `user:login` payload.
class LoginPayload extends AuthPayload {
  const LoginPayload({
    required super.username,
    required super.password,
    super.pin,
    super.deviceId,
    super.name,
  });

  factory LoginPayload.fromJson(Map<String, dynamic> json) {
    return LoginPayload(
      username: readString(json['username']),
      password: readString(json['password']),
      pin: readNullableString(json['pin']),
      deviceId: readNullableString(json['deviceId']),
      name: readNullableString(json['name']),
    );
  }
}

/// Parsed form of `register_success` / `login_success` /
/// `register_error` / `login_error`.
sealed class AuthResult {
  const AuthResult();

  factory AuthResult.fromJson(Map<String, dynamic> json) {
    final kind = readString(json['kind']);
    if (kind == 'login_success' || kind == 'register_success') {
      return AuthSuccess(
        kind: kind,
        userId: readString(json['userId']),
        username: readString(json['username']),
      );
    }
    return AuthFailure(
      kind: kind.isEmpty ? 'auth_error' : kind,
      reason: readString(json['reason']),
    );
  }

  String get kind;
  bool get isSuccess => this is AuthSuccess;
}

final class AuthSuccess extends AuthResult {
  const AuthSuccess({
    required this.kind,
    required this.userId,
    required this.username,
  });

  @override
  final String kind;
  final String userId;
  final String username;

  @override
  bool get isSuccess => true;

  @override
  String toString() => 'AuthSuccess($kind, $username)';
}

final class AuthFailure extends AuthResult {
  const AuthFailure({required this.kind, required this.reason});

  @override
  final String kind;
  final String reason;

  /// User-facing text for this failure.
  String get message => friendlyReason(reason);

  @override
  bool get isSuccess => false;

  @override
  String toString() => 'AuthFailure($kind, $reason)';
}

/// The wire contract uses the same success/error shape for both flows.
typedef LoginResult = AuthResult;
typedef RegisterResult = AuthResult;
