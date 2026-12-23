import 'json_utils.dart';

/// Local view of a 1:1 call.
///
/// Mirrors the web client's `callState` union: the signaling handshake is the
/// same on both platforms, only the media stack differs.
enum CallState { idle, calling, incoming, connected }

/// Outbound `call:offer` payload. The server relays it to `to` and attaches
/// the sender identity on the way out.
class CallOfferPayload {
  const CallOfferPayload({required this.to, required this.sdp});

  factory CallOfferPayload.fromJson(Map<String, dynamic> json) {
    return CallOfferPayload(
      to: readString(json['to']),
      sdp: readString(json['sdp']),
    );
  }

  final String to;
  final String sdp;

  Map<String, dynamic> toJson() => <String, dynamic>{'to': to, 'sdp': sdp};
}

/// Outbound `call:answer` payload.
class CallAnswerPayload {
  const CallAnswerPayload({required this.to, required this.sdp});

  factory CallAnswerPayload.fromJson(Map<String, dynamic> json) {
    return CallAnswerPayload(
      to: readString(json['to']),
      sdp: readString(json['sdp']),
    );
  }

  final String to;
  final String sdp;

  Map<String, dynamic> toJson() => <String, dynamic>{'to': to, 'sdp': sdp};
}

/// Outbound `call:ice` payload.
///
/// [candidate] is the serialized ICE candidate exactly as the web client
/// sends it (`JSON.stringify` of the browser candidate), so both clients can
/// parse each other's candidates without a translation layer.
class CallIcePayload {
  const CallIcePayload({required this.to, required this.candidate});

  factory CallIcePayload.fromJson(Map<String, dynamic> json) {
    return CallIcePayload(
      to: readString(json['to']),
      candidate: readString(json['candidate']),
    );
  }

  final String to;
  final String candidate;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'to': to,
    'candidate': candidate,
  };
}

/// Outbound `call:end` / `call:reject` payload — both carry only the peer.
class CallEndPayload {
  const CallEndPayload({required this.to});

  factory CallEndPayload.fromJson(Map<String, dynamic> json) {
    return CallEndPayload(to: readString(json['to']));
  }

  final String to;

  Map<String, dynamic> toJson() => <String, dynamic>{'to': to};
}

/// Inbound `call:offer` relay.
class CallOfferRelay {
  const CallOfferRelay({
    required this.from,
    required this.fromUsername,
    required this.sdp,
  });

  factory CallOfferRelay.fromJson(Map<String, dynamic> json) {
    return CallOfferRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      sdp: readString(json['sdp']),
    );
  }

  final String from;
  final String fromUsername;
  final String sdp;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'from': from,
    'fromUsername': fromUsername,
    'sdp': sdp,
  };
}

/// Inbound `call:answer` relay.
class CallAnswerRelay {
  const CallAnswerRelay({
    required this.from,
    required this.fromUsername,
    required this.sdp,
  });

  factory CallAnswerRelay.fromJson(Map<String, dynamic> json) {
    return CallAnswerRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      sdp: readString(json['sdp']),
    );
  }

  final String from;
  final String fromUsername;
  final String sdp;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'from': from,
    'fromUsername': fromUsername,
    'sdp': sdp,
  };
}

/// Inbound `call:ice` relay. [candidate] stays a JSON string: the transport
/// decodes it right before handing it to the peer connection.
class CallIceRelay {
  const CallIceRelay({
    required this.from,
    required this.fromUsername,
    required this.candidate,
  });

  factory CallIceRelay.fromJson(Map<String, dynamic> json) {
    return CallIceRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      candidate: readString(json['candidate']),
    );
  }

  final String from;
  final String fromUsername;
  final String candidate;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'from': from,
    'fromUsername': fromUsername,
    'candidate': candidate,
  };
}

/// Inbound `call:end` / `call:reject` relay.
///
/// The two events differ only in intent (hang up vs. decline); the payload is
/// the same, so one model covers both.
class CallEndRelay {
  const CallEndRelay({required this.from, required this.fromUsername});

  factory CallEndRelay.fromJson(Map<String, dynamic> json) {
    return CallEndRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
    );
  }

  final String from;
  final String fromUsername;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'from': from,
    'fromUsername': fromUsername,
  };
}

// ── Item 13: in-call chat, raise-hand and SFU key relay ────────────────────

/// Outbound `call:chat` — one pairwise ciphertext for the peer.
class CallChatPayload {
  const CallChatPayload({
    required this.to,
    required this.ciphertext,
    required this.iv,
  });

  factory CallChatPayload.fromJson(Map<String, dynamic> json) {
    return CallChatPayload(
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

/// Inbound `call:chat` relay — echoed to the sender as well, so receivers
/// drop entries whose `fromUsername` is themselves.
class CallChatRelay {
  const CallChatRelay({
    required this.from,
    required this.fromUsername,
    required this.ciphertext,
    required this.iv,
    required this.at,
  });

  factory CallChatRelay.fromJson(Map<String, dynamic> json) {
    return CallChatRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      ciphertext: readString(json['ciphertext']),
      iv: readString(json['iv']),
      at: readInt(json['at']),
    );
  }

  final String from;
  final String fromUsername;
  final String ciphertext;
  final String iv;
  final int at;
}

/// One pairwise ciphertext of a group fan-out (`to` = username).
class GroupCallCiphertextEntry {
  const GroupCallCiphertextEntry({
    required this.to,
    required this.ciphertext,
    required this.iv,
  });

  factory GroupCallCiphertextEntry.fromJson(Map<String, dynamic> json) {
    return GroupCallCiphertextEntry(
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

/// Outbound `group_call:chat` — per-member fan-out of one plaintext.
class GroupCallChatPayload {
  const GroupCallChatPayload({required this.groupId, required this.ciphertexts});

  factory GroupCallChatPayload.fromJson(Map<String, dynamic> json) {
    return GroupCallChatPayload(
      groupId: readString(json['groupId']),
      ciphertexts: readList(json['ciphertexts'])
          .map((entry) => GroupCallCiphertextEntry.fromJson(asJsonMap(entry)))
          .toList(),
    );
  }

  final String groupId;
  final List<GroupCallCiphertextEntry> ciphertexts;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'ciphertexts': ciphertexts.map((entry) => entry.toJson()).toList(),
  };
}

/// Inbound `group_call:chat` relay — echoed to the sender as well.
class GroupCallChatRelay {
  const GroupCallChatRelay({
    required this.groupId,
    required this.from,
    required this.fromUsername,
    required this.ciphertexts,
    required this.at,
  });

  factory GroupCallChatRelay.fromJson(Map<String, dynamic> json) {
    return GroupCallChatRelay(
      groupId: readString(json['groupId']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      ciphertexts: readList(json['ciphertexts'])
          .map((entry) => GroupCallCiphertextEntry.fromJson(asJsonMap(entry)))
          .toList(),
      at: readInt(json['at']),
    );
  }

  final String groupId;
  final String from;
  final String fromUsername;
  final List<GroupCallCiphertextEntry> ciphertexts;
  final int at;
}

/// Outbound `call:hand` — pure relay, no server state.
class CallHandPayload {
  const CallHandPayload({required this.to, required this.raised});

  factory CallHandPayload.fromJson(Map<String, dynamic> json) {
    return CallHandPayload(
      to: readString(json['to']),
      raised: json['raised'] == true,
    );
  }

  final String to;
  final bool raised;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'to': to,
    'raised': raised,
  };
}

/// Inbound `call:hand` relay — echoed to the sender, which applies it.
class CallHandRelay {
  const CallHandRelay({
    required this.from,
    required this.fromUsername,
    required this.raised,
  });

  factory CallHandRelay.fromJson(Map<String, dynamic> json) {
    return CallHandRelay(
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      raised: json['raised'] == true,
    );
  }

  final String from;
  final String fromUsername;
  final bool raised;
}

/// Outbound `group_call:hand`.
class GroupCallHandPayload {
  const GroupCallHandPayload({required this.groupId, required this.raised});

  factory GroupCallHandPayload.fromJson(Map<String, dynamic> json) {
    return GroupCallHandPayload(
      groupId: readString(json['groupId']),
      raised: json['raised'] == true,
    );
  }

  final String groupId;
  final bool raised;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'raised': raised,
  };
}

/// Inbound `group_call:hand` relay — fanned out to every member including
/// the sender, so the relay is the single source of truth.
class GroupCallHandRelay {
  const GroupCallHandRelay({
    required this.groupId,
    required this.from,
    required this.fromUsername,
    required this.raised,
  });

  factory GroupCallHandRelay.fromJson(Map<String, dynamic> json) {
    return GroupCallHandRelay(
      groupId: readString(json['groupId']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      raised: json['raised'] == true,
    );
  }

  final String groupId;
  final String from;
  final String fromUsername;
  final bool raised;
}

/// Outbound `group_call:key` — transient SFU media-key distribution
/// (13.2): relay-only, never stored.
class GroupCallKeyPayload {
  const GroupCallKeyPayload({required this.groupId, required this.ciphertexts});

  factory GroupCallKeyPayload.fromJson(Map<String, dynamic> json) {
    return GroupCallKeyPayload(
      groupId: readString(json['groupId']),
      ciphertexts: readList(json['ciphertexts'])
          .map((entry) => GroupCallCiphertextEntry.fromJson(asJsonMap(entry)))
          .toList(),
    );
  }

  final String groupId;
  final List<GroupCallCiphertextEntry> ciphertexts;

  Map<String, dynamic> toJson() => <String, dynamic>{
    'groupId': groupId,
    'ciphertexts': ciphertexts.map((entry) => entry.toJson()).toList(),
  };
}

/// Inbound `group_call:key` relay — no echo; the sender keeps its copy.
class GroupCallKeyRelay {
  const GroupCallKeyRelay({
    required this.groupId,
    required this.from,
    required this.fromUsername,
    required this.ciphertexts,
    required this.at,
  });

  factory GroupCallKeyRelay.fromJson(Map<String, dynamic> json) {
    return GroupCallKeyRelay(
      groupId: readString(json['groupId']),
      from: readString(json['from']),
      fromUsername: readString(json['fromUsername']),
      ciphertexts: readList(json['ciphertexts'])
          .map((entry) => GroupCallCiphertextEntry.fromJson(asJsonMap(entry)))
          .toList(),
      at: readInt(json['at']),
    );
  }

  final String groupId;
  final String from;
  final String fromUsername;
  final List<GroupCallCiphertextEntry> ciphertexts;
  final int at;
}

/// Snapshot handed to SFU joiners right after `sfu_credentials` (mesh
/// joiners get the same data inside `group_call:roster`).
class GroupCallHandStatePayload {
  const GroupCallHandStatePayload({required this.groupId, required this.hands});

  factory GroupCallHandStatePayload.fromJson(Map<String, dynamic> json) {
    final hands = <String, bool>{};
    final raw = json['hands'];
    if (raw is Map) {
      raw.forEach((key, value) {
        if (key is String && value == true) hands[key] = true;
      });
    }
    return GroupCallHandStatePayload(
      groupId: readString(json['groupId']),
      hands: hands,
    );
  }

  final String groupId;
  final Map<String, bool> hands;
}
