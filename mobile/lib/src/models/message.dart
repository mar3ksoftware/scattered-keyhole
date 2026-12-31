import 'json_utils.dart';
import 'media.dart';
import 'poll.dart';

/// Outbound `message:send` payload.
class EncryptedMessagePayload {
  const EncryptedMessagePayload({
    required this.id,
    required this.to,
    required this.ciphertext,
    required this.iv,
  });

  factory EncryptedMessagePayload.fromJson(Map<String, dynamic> json) {
    return EncryptedMessagePayload(
      id: readString(json['id']),
      to: readString(json['to']),
      ciphertext: readString(json['ciphertext']),
      iv: readString(json['iv']),
    );
  }

  /// Client-generated UUIDv4 identifying the send.
  final String id;
  final String to;
  final String ciphertext;
  final String iv;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'id': id,
    'to': to,
    'ciphertext': ciphertext,
    'iv': iv,
  };
}

/// One recipient's copy of an encrypted group message.
class GroupCiphertext {
  const GroupCiphertext({
    required this.to,
    required this.ciphertext,
    required this.iv,
  });

  factory GroupCiphertext.fromJson(Map<String, dynamic> json) {
    return GroupCiphertext(
      to: readString(json['to']),
      ciphertext: readString(json['ciphertext']),
      iv: readString(json['iv']),
    );
  }

  final String to;
  final String ciphertext;
  final String iv;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'to': to,
    'ciphertext': ciphertext,
    'iv': iv,
  };
}

/// Inbound `private_message` wire payload.
///
/// `timestamp` is Unix epoch milliseconds. The server echoes the sender's own
/// message back to them, so both `fromUsername` and `toUsername` are present.
class PrivateMessage {
  const PrivateMessage({
    this.id = '',
    required this.from,
    required this.fromUsername,
    required this.to,
    required this.toUsername,
    required this.ciphertext,
    required this.iv,
    required this.timestamp,
  });

  factory PrivateMessage.fromJson(Map<String, dynamic> json) {
    return PrivateMessage(
      id: readString(json['id']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      to: readString(json['to']),
      toUsername: readString(json['toUsername']),
      ciphertext: readString(json['ciphertext']),
      iv: readString(json['iv']),
      timestamp: readInt(json['timestamp']),
    );
  }

  /// Client-generated UUIDv4; empty on legacy sends without one.
  final String id;
  final String from;
  final String fromUsername;
  final String to;
  final String toUsername;
  final String ciphertext;
  final String iv;
  final int timestamp;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (id.isNotEmpty) 'id': id,
    'from': from,
    'fromUsername': fromUsername,
    'to': to,
    'toUsername': toUsername,
    'ciphertext': ciphertext,
    'iv': iv,
    'timestamp': timestamp,
  };

  /// Stable identity for the message, used to dedupe re-deliveries and to
  /// replace a placeholder once decryption succeeds.
  String get dedupeKey =>
      '$from\u001f$to\u001f$timestamp\u001f$ciphertext\u001f$iv';
}

/// A private message after decryption, ready for rendering.
class DecryptedMessage {
  const DecryptedMessage({
    this.id = '',
    required this.from,
    required this.fromUsername,
    required this.to,
    required this.toUsername,
    required this.plaintext,
    this.body,
    this.reply,
    this.edited = false,
    this.deleted = false,
    required this.timestamp,
    required this.isOwn,
    required this.decryptionFailed,
    this.media,
    this.mediaCap,
    this.mediaAlbum,
    this.poll,
    this.expiresAt,
    this.burnSeconds,
    this.isSystem = false,
  });

  factory DecryptedMessage.fromJson(Map<String, dynamic> json) {
    return DecryptedMessage(
      id: readString(json['id']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      to: readString(json['to']),
      toUsername: readString(json['toUsername']),
      plaintext: readString(json['plaintext']),
      body: json['body'] is String ? json['body'] as String : null,
      reply: json['reply'] is Map ? Map<String, dynamic>.from(json['reply'] as Map) : null,
      edited: readBool(json['edited']),
      deleted: readBool(json['deleted']),
      timestamp: readInt(json['timestamp']),
      isOwn: readBool(json['isOwn']),
      decryptionFailed: readBool(json['decryptionFailed']),
      media: MediaDescriptor.tryFromJson(json['media']),
      mediaCap: json['mediaCap'] is String ? json['mediaCap'] as String : null,
      mediaAlbum: json['mediaAlbum'] is List
          ? (json['mediaAlbum'] as List)
                .map(MediaDescriptor.tryFromJson)
                .whereType<MediaDescriptor>()
                .toList(growable: false)
          : null,
      poll: PollDefinition.tryFromJson(json['poll']),
      expiresAt: json['expiresAt'] is int ? json['expiresAt'] as int : null,
      burnSeconds: json['burnSeconds'] is int ? json['burnSeconds'] as int : null,
    );
  }

  /// Client-generated UUIDv4; empty on legacy sends without one.
  final String id;
  final String from;
  final String fromUsername;
  final String to;
  final String toUsername;

  /// Raw decrypted payload (envelope JSON for text sends).
  final String plaintext;

  /// Envelope-unwrapped text body; null for raw/failed decryption.
  final String? body;

  /// Reply target `{from, to, excerpt, groupId?}` when this is a reply.
  final Map<String, dynamic>? reply;

  final bool edited;
  final bool deleted;
  final int timestamp;
  final bool isOwn;
  final bool decryptionFailed;

  /// Attachment descriptor parsed from the plaintext, or null for text.
  final MediaDescriptor? media;

  /// Item 11.1: caption + album extras for media envelopes (absent otherwise).
  final String? mediaCap;
  final List<MediaDescriptor>? mediaAlbum;

  /// Poll definition parsed from the plaintext, or null for anything else.
  /// Poll questions stay out of [body] so unread/mention parsing never
  /// sees them (C5).
  final PollDefinition? poll;

  /// Disappearance deadline in Unix epoch ms from the envelope's `exp`
  /// (spec C); null when the timer is off or the value was malformed.
  final int? expiresAt;

  /// Item 15.1: burn-on-read delay in seconds from the envelope's `burn`;
  /// null when absent or malformed. Incoming messages start a countdown on
  /// first render; the flag itself never leaves the ciphertext.
  final int? burnSeconds;
  final bool isSystem;

  /// The other participant in this conversation, regardless of direction.
  String get peerUsername => isOwn ? toUsername : fromUsername;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (id.isNotEmpty) 'id': id,
    'from': from,
    'fromUsername': fromUsername,
    'to': to,
    'toUsername': toUsername,
    'plaintext': plaintext,
    if (body != null) 'body': body,
    if (reply != null) 'reply': reply,
    'edited': edited,
    'deleted': deleted,
    'timestamp': timestamp,
    'isOwn': isOwn,
    'decryptionFailed': decryptionFailed,
    if (media != null) 'media': media!.toJson(),
    if (mediaCap != null) 'mediaCap': mediaCap,
    if (mediaAlbum != null && mediaAlbum!.isNotEmpty)
      'mediaAlbum': mediaAlbum!.map((d) => d.toJson()).toList(growable: false),
    if (poll != null) 'poll': poll!.toJson(),
    if (expiresAt != null) 'expiresAt': expiresAt,
    if (burnSeconds != null) 'burnSeconds': burnSeconds,
  };

  DecryptedMessage copyWith({
    String? id,
    String? plaintext,
    String? body,
    Map<String, dynamic>? reply,
    bool? edited,
    bool? deleted,
    bool? decryptionFailed,
    MediaDescriptor? media,
    String? mediaCap,
    List<MediaDescriptor>? mediaAlbum,
    PollDefinition? poll,
    int? expiresAt,
    int? burnSeconds,
    bool? isSystem,
  }) {
    return DecryptedMessage(
      id: id ?? this.id,
      from: from,
      fromUsername: fromUsername,
      to: to,
      toUsername: toUsername,
      plaintext: plaintext ?? this.plaintext,
      body: body ?? this.body,
      reply: reply ?? this.reply,
      edited: edited ?? this.edited,
      deleted: deleted ?? this.deleted,
      timestamp: timestamp,
      isOwn: isOwn,
      decryptionFailed: decryptionFailed ?? this.decryptionFailed,
      media: media ?? this.media,
      mediaCap: mediaCap ?? this.mediaCap,
      mediaAlbum: mediaAlbum ?? this.mediaAlbum,
      poll: poll ?? this.poll,
      expiresAt: expiresAt ?? this.expiresAt,
      burnSeconds: burnSeconds ?? this.burnSeconds,
      isSystem: isSystem ?? this.isSystem,
    );
  }
}

/// Outbound `group:message:send` payload.
class GroupEncryptedPayload {
  const GroupEncryptedPayload({
    required this.id,
    required this.groupId,
    required this.ciphertexts,
  });

  factory GroupEncryptedPayload.fromJson(Map<String, dynamic> json) {
    return GroupEncryptedPayload(
      id: readString(json['id']),
      groupId: readString(json['groupId']),
      ciphertexts: readList(
        json['ciphertexts'],
      ).map((entry) => GroupCiphertext.fromJson(asJsonMap(entry))).toList(),
    );
  }

  /// Client-generated UUIDv4 identifying the send.
  final String id;
  final String groupId;
  final List<GroupCiphertext> ciphertexts;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'id': id,
    'groupId': groupId,
    'ciphertexts': ciphertexts.map((entry) => entry.toJson()).toList(),
  };
}

/// Inbound `group:message` wire payload.
class GroupMessage {
  const GroupMessage({
    this.id = '',
    required this.groupId,
    required this.from,
    required this.fromUsername,
    required this.ciphertexts,
    required this.timestamp,
  });

  factory GroupMessage.fromJson(Map<String, dynamic> json) {
    return GroupMessage(
      id: readString(json['id']),
      groupId: readString(json['groupId']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      ciphertexts: readList(
        json['ciphertexts'],
      ).map((entry) => GroupCiphertext.fromJson(asJsonMap(entry))).toList(),
      timestamp: readInt(json['timestamp']),
    );
  }

  /// Client-generated UUIDv4; empty on legacy sends without one.
  final String id;
  final String groupId;
  final String from;
  final String fromUsername;
  final List<GroupCiphertext> ciphertexts;
  final int timestamp;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (id.isNotEmpty) 'id': id,
    'groupId': groupId,
    'from': from,
    'fromUsername': fromUsername,
    'ciphertexts': ciphertexts.map((entry) => entry.toJson()).toList(),
    'timestamp': timestamp,
  };

  String get dedupeKey =>
      '$groupId\u001f$from\u001f$timestamp\u001f'
      '${ciphertexts.map((entry) => '${entry.to}:${entry.ciphertext}:${entry.iv}').join(',')}';
}

/// A group message after decryption, ready for rendering.
class DecryptedGroupMessage {
  const DecryptedGroupMessage({
    this.id = '',
    required this.groupId,
    required this.from,
    required this.fromUsername,
    required this.plaintext,
    this.body,
    this.reply,
    this.edited = false,
    this.deleted = false,
    required this.timestamp,
    required this.isOwn,
    required this.decryptionFailed,
    this.media,
    this.mediaCap,
    this.mediaAlbum,
    this.poll,
    this.expiresAt,
    this.isSystem = false,
  });

  factory DecryptedGroupMessage.fromJson(Map<String, dynamic> json) {
    return DecryptedGroupMessage(
      id: readString(json['id']),
      groupId: readString(json['groupId']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      plaintext: readString(json['plaintext']),
      body: json['body'] is String ? json['body'] as String : null,
      reply: json['reply'] is Map ? Map<String, dynamic>.from(json['reply'] as Map) : null,
      edited: readBool(json['edited']),
      deleted: readBool(json['deleted']),
      timestamp: readInt(json['timestamp']),
      isOwn: readBool(json['isOwn']),
      decryptionFailed: readBool(json['decryptionFailed']),
      media: MediaDescriptor.tryFromJson(json['media']),
      mediaCap: json['mediaCap'] is String ? json['mediaCap'] as String : null,
      mediaAlbum: json['mediaAlbum'] is List
          ? (json['mediaAlbum'] as List)
                .map(MediaDescriptor.tryFromJson)
                .whereType<MediaDescriptor>()
                .toList(growable: false)
          : null,
      poll: PollDefinition.tryFromJson(json['poll']),
      expiresAt: json['expiresAt'] is int ? json['expiresAt'] as int : null,
    );
  }

  /// Client-generated UUIDv4; empty on legacy sends without one.
  final String id;
  final String groupId;
  final String from;
  final String fromUsername;

  /// Raw decrypted payload (envelope JSON for text sends).
  final String plaintext;

  /// Envelope-unwrapped text body; null for raw/failed decryption.
  final String? body;

  /// Reply target `{from, to, excerpt, groupId?}` when this is a reply.
  final Map<String, dynamic>? reply;

  final bool edited;
  final bool deleted;
  final int timestamp;
  final bool isOwn;
  final bool decryptionFailed;

  /// Attachment descriptor parsed from the plaintext, or null for text.
  final MediaDescriptor? media;

  /// Item 11.1: caption + album extras for media envelopes (absent otherwise).
  final String? mediaCap;
  final List<MediaDescriptor>? mediaAlbum;

  /// Poll definition parsed from the plaintext, or null for anything else.
  /// Poll questions stay out of [body] so unread/mention parsing never
  /// sees them (C5).
  final PollDefinition? poll;

  /// Disappearance deadline in Unix epoch ms from the envelope's `exp`
  /// (spec C); null when the timer is off or the value was malformed.
  final int? expiresAt;
  final bool isSystem;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (id.isNotEmpty) 'id': id,
    'groupId': groupId,
    'from': from,
    'fromUsername': fromUsername,
    'plaintext': plaintext,
    if (body != null) 'body': body,
    if (reply != null) 'reply': reply,
    'edited': edited,
    'deleted': deleted,
    'timestamp': timestamp,
    'isOwn': isOwn,
    'decryptionFailed': decryptionFailed,
    if (media != null) 'media': media!.toJson(),
    if (mediaCap != null) 'mediaCap': mediaCap,
    if (mediaAlbum != null && mediaAlbum!.isNotEmpty)
      'mediaAlbum': mediaAlbum!.map((d) => d.toJson()).toList(growable: false),
    if (poll != null) 'poll': poll!.toJson(),
    if (expiresAt != null) 'expiresAt': expiresAt,
  };

  DecryptedGroupMessage copyWith({
    String? id,
    String? plaintext,
    String? body,
    Map<String, dynamic>? reply,
    bool? edited,
    bool? deleted,
    bool? decryptionFailed,
    MediaDescriptor? media,
    String? mediaCap,
    List<MediaDescriptor>? mediaAlbum,
    PollDefinition? poll,
    int? expiresAt,
    bool? isSystem,
  }) {
    return DecryptedGroupMessage(
      id: id ?? this.id,
      groupId: groupId,
      from: from,
      fromUsername: fromUsername,
      plaintext: plaintext ?? this.plaintext,
      body: body ?? this.body,
      reply: reply ?? this.reply,
      edited: edited ?? this.edited,
      deleted: deleted ?? this.deleted,
      timestamp: timestamp,
      isOwn: isOwn,
      decryptionFailed: decryptionFailed ?? this.decryptionFailed,
      media: media ?? this.media,
      mediaCap: mediaCap ?? this.mediaCap,
      mediaAlbum: mediaAlbum ?? this.mediaAlbum,
      poll: poll ?? this.poll,
      expiresAt: expiresAt ?? this.expiresAt,
      isSystem: isSystem ?? this.isSystem,
    );
  }
}
