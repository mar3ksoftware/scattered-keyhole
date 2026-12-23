// ── SFU SFrame key coordination (Item 13, decision 4) ─────────────────────
//
// Pure logic only — no livekit_client import, so widget/controller tests
// can exercise the convergence rule. The transport glue (key provider)
// lives in sfu_transport.dart.
//
// Protocol: the participant with the smallest userId in the room owns key
// GENERATION (once per call, and only while it holds no key yet). Key
// material travels as a JSON envelope `{k, by}` inside pairwise-encrypted
// `group_call:key` payloads; receivers adopt an envelope only when its
// generator id is lexicographically smaller than their current one, so two
// simultaneous starters always converge on ONE key. Every membership change
// re-fans the current key out to sync late joiners. The provider keeps a
// single active key; the adoption rule is what prevents split-brain.

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

const int sfuKeyBytes = 32;

/// One participant's view of the room's active SFrame key.
class SfuKeyState {
  const SfuKeyState({required this.key, required this.generator});

  final Uint8List key;
  final String generator;
}

/// What this participant should do on a (debounced) membership change.
sealed class SfuKeyAction {
  const SfuKeyAction();
}

class SfuKeyGenerate extends SfuKeyAction {
  const SfuKeyGenerate(this.key);
  final Uint8List key;
}

class SfuKeySync extends SfuKeyAction {
  const SfuKeySync();
}

class SfuKeyWait extends SfuKeyAction {
  const SfuKeyWait();
}

final Random _secureRandom = Random.secure();

Uint8List generateSfuKeyBytes() =>
    Uint8List.fromList(List<int>.generate(sfuKeyBytes, (_) => _secureRandom.nextInt(256)));

/// Deterministic owner: lexicographically smallest identity, null when the
/// room is empty (self is always passed in by the caller).
String? pickSfuKeyOwner(Iterable<String> identities) {
  String? owner;
  for (final identity in identities) {
    if (owner == null || identity.compareTo(owner) < 0) owner = identity;
  }
  return owner;
}

/// Owner without a key yet → generate; any key holder → re-fan-out the
/// current key (sync late joiners); everyone else → wait.
SfuKeyAction decideSfuKeyAction(
  String selfIdentity,
  List<String> identities,
  SfuKeyState? current,
) {
  if (current != null) return const SfuKeySync();
  final owner = pickSfuKeyOwner(identities);
  if (owner == selfIdentity) return SfuKeyGenerate(generateSfuKeyBytes());
  return const SfuKeyWait();
}

/// Adopt only strictly-smaller generator ids (first key adopts immediately).
bool shouldAdoptSfuKey(SfuKeyState? current, String incomingGenerator) {
  if (current == null) return true;
  return incomingGenerator.compareTo(current.generator) < 0;
}

/// Envelope = the plaintext that rides INSIDE the pairwise ciphertexts.
String encodeSfuKeyEnvelope(Uint8List key, String generator) =>
    jsonEncode(<String, String>{
      'k': base64Encode(key),
      'by': generator,
    });

SfuKeyState? decodeSfuKeyEnvelope(String text) {
  try {
    final parsed = jsonDecode(text);
    if (parsed is! Map<String, dynamic>) return null;
    final k = parsed['k'];
    final by = parsed['by'];
    if (k is! String || by is! String) return null;
    final key = base64Decode(k);
    if (key.length != sfuKeyBytes) return null;
    return SfuKeyState(key: Uint8List.fromList(key), generator: by);
  } catch (_) {
    return null;
  }
}
