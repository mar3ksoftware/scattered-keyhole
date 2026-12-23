// ── In-call chat (Item 13) ────────────────────────────────────────────────
//
// E2EE, relay-only, wiped when the call ends. Messages live in controller
// state only — nothing here ever touches SharedPreferences or the server's
// stores. The crypto shape mirrors the DM/group message paths so the server
// sees the same opaque ciphertexts it already relays.

import '../crypto/e2ee.dart';
import '../models/json_utils.dart';

/// Client plaintext cap (spec 13.1). The server caps ciphertext size; this
/// keeps oversized pastes from being encrypted into a rejected payload.
const int callChatMaxChars = 500;

/// Bounded transcript: a long call should not grow unbounded state.
const int callChatMaxMessages = 200;

/// One rendered in-call chat line.
class CallChatMessage {
  const CallChatMessage({
    required this.id,
    required this.fromUsername,
    required this.text,
    required this.at,
    required this.self,
  });

  final String id;
  final String fromUsername;
  final String text;
  final int at;
  final bool self;
}

/// Structural subset of E2eeSession the call-chat paths need, so tests can
/// supply an in-memory implementation backed by real AES-GCM.
abstract interface class CallChatCrypto {
  bool hasSharedKey(String peerUsername);
  Future<void> ensureSelfKey(String username);
  Future<EncryptedPayload> encrypt(String peerUsername, String plaintext);
  Future<String> decrypt(String peerUsername, String ciphertext, String iv);
}

/// One pairwise ciphertext inside a group fan-out (`to` = username).
class CallChatCipherEntry {
  const CallChatCipherEntry({
    required this.to,
    required this.ciphertext,
    required this.iv,
  });

  factory CallChatCipherEntry.fromJson(Map<String, dynamic> json) {
    return CallChatCipherEntry(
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

String clipCallChatText(String text) =>
    text.length <= callChatMaxChars ? text : text.substring(0, callChatMaxChars);

List<CallChatMessage> appendCallChat(
  List<CallChatMessage> messages,
  CallChatMessage message,
) {
  final next = <CallChatMessage>[...messages, message];
  if (next.length <= callChatMaxMessages) return next;
  return next.sublist(next.length - callChatMaxMessages);
}

/// 1:1: one ciphertext for the peer. Returns null when the secure session
/// is not ready — the caller surfaces the frozen "Secure session not ready"
/// error and nothing is emitted.
Future<EncryptedPayload?> encryptCallChatDm(
  CallChatCrypto crypto,
  String peerUsername,
  String text,
) async {
  if (!crypto.hasSharedKey(peerUsername)) return null;
  try {
    return await crypto.encrypt(peerUsername, clipCallChatText(text));
  } catch (_) {
    return null;
  }
}

/// Group: per-member fan-out over pairwise keys (the `group:message:send`
/// pattern). The self entry is included so the sender's own echo decrypts.
Future<List<CallChatCipherEntry>?> encryptCallChatGroup(
  CallChatCrypto crypto,
  String selfUsername,
  List<String> memberUsernames,
  String text,
) async {
  try {
    await crypto.ensureSelfKey(selfUsername);
  } catch (_) {
    return null;
  }
  final plaintext = clipCallChatText(text);
  final ciphertexts = <CallChatCipherEntry>[];
  for (final username in memberUsernames) {
    if (!crypto.hasSharedKey(username)) continue;
    try {
      final payload = await crypto.encrypt(username, plaintext);
      ciphertexts.add(
        CallChatCipherEntry(
          to: username,
          ciphertext: payload.ciphertext,
          iv: payload.iv,
        ),
      );
    } catch (_) {
      if (username == selfUsername) return null;
    }
  }
  // The self entry proves the session works; without it the echo would be
  // undecryptable and the send is meaningless.
  if (!ciphertexts.any((entry) => entry.to == selfUsername)) return null;
  return ciphertexts;
}

/// Receiver side: pull our own entry out of a relayed fan-out and decrypt
/// it with the sender's shared key. Returns null when the relay did not
/// address us or decryption fails (never throws — a bad frame must not
/// crash the call UI).
Future<String?> decryptCallChatEntry(
  CallChatCrypto crypto,
  String fromUsername,
  List<CallChatCipherEntry> ciphertexts,
  String selfUsername,
) async {
  CallChatCipherEntry? entry;
  for (final candidate in ciphertexts) {
    if (candidate.to == selfUsername) {
      entry = candidate;
      break;
    }
  }
  if (entry == null) return null;
  try {
    return await crypto.decrypt(fromUsername, entry.ciphertext, entry.iv);
  } catch (_) {
    return null;
  }
}
