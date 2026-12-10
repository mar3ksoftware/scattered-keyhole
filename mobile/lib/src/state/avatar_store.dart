// ── Local avatar state (item 10.1) ───────────────────────────────────────
//
// `username -> AvatarEntry` mapping persisted under the SharedPreferences
// key `avatar_keys` (last-wins by ts, bounded ~100 entries) plus the
// in-memory decrypted-image cache. Client-only state: the server never
// sees this map. Persistence is best-effort and never blocks send paths.

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:shared_preferences/shared_preferences.dart';

import '../utils/avatar.dart';

/// SharedPreferences key for the persisted mapping.
const String kAvatarKeysPref = 'avatar_keys';

/// Minimal contract the avatar widget needs from the controller, so tests
/// can stub it without standing up the whole chat pipeline.
abstract class AvatarSource {
  /// Mapping entry for [username] (null = letter placeholder).
  AvatarEntry? avatarOf(String username);

  /// Decrypted bytes on demand; null while unavailable (fetch, rate
  /// limit, permanent failure all collapse to the letter).
  Future<Uint8List?> avatarImage(String username);

  /// Display name used for the letter fallback.
  String displayNameOf(String username);
}

/// Upper bound for the mapping (spec: bounded ~100 entries).
const int kAvatarMaxEntries = 100;

class AvatarStore {
  final Map<String, AvatarEntry> _entries = <String, AvatarEntry>{};

  /// fileId -> decrypted PNG bytes (session memory only).
  final Map<String, Uint8List> _images = <String, Uint8List>{};

  /// fileId -> in-flight fetch (dedupe concurrent widget requests).
  final Map<String, Future<Uint8List?>> _inFlight = <String, Future<Uint8List?>>{};

  /// FileIds whose blob is permanently gone or failed verification — the
  /// letter placeholder stays without hammering the server.
  final Set<String> _failed = <String>{};

  /// Last attempt per fileId: bounds transient-error retries to one per
  /// 10s no matter how often widgets re-check.
  final Map<String, int> _attemptAt = <String, int>{};

  SharedPreferences? _prefs;
  bool _loadStarted = false;

  /// Loads the persisted mapping. Best-effort: failures leave the store
  /// empty and in-memory only. Safe to call once at controller start; in
  /// widget tests `SharedPreferences.setMockInitialValues` must be
  /// installed first (see ui_test_support).
  Future<void> load() async {
    if (_loadStarted) return;
    _loadStarted = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      _prefs = prefs;
      final raw = prefs.getString(kAvatarKeysPref);
      if (raw == null || raw.isEmpty) return;
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      decoded.forEach((key, value) {
        if (key is! String || value is! Map) return;
        final entry = AvatarEntry.fromJson(value);
        if (entry == null) return;
        // Merge, never clobber: an entry already in memory (set this
        // session before load finished) wins when it is newer.
        put(key, entry);
      });
    } catch (_) {
      // Corrupt or unavailable storage — start empty.
    }
  }

  AvatarEntry? get(String username) => _entries[username];

  /// Last-wins by ts: an older announcement never replaces a newer one.
  /// `f: ''` clears. Returns true when the store now reflects [entry].
  bool put(String username, AvatarEntry entry) {
    if (username.isEmpty) return false;
    final current = _entries[username];
    if (current != null && current.ts > entry.ts) return false;
    if (entry.isClear) {
      if (current == null) return true;
      _entries.remove(username);
      _persist();
      return true;
    }
    _entries[username] = entry;
    if (_entries.length > kAvatarMaxEntries) {
      String? oldestKey;
      var oldestTs = 0x7FFFFFFFFFFFFFFF;
      _entries.forEach((key, value) {
        if (value.ts < oldestTs) {
          oldestTs = value.ts;
          oldestKey = key;
        }
      });
      if (oldestKey != null) _entries.remove(oldestKey);
    }
    _persist();
    return true;
  }

  void _persist() {
    final prefs = _prefs;
    if (prefs == null) return;
    final encoded = jsonEncode(<String, dynamic>{
      for (final entry in _entries.entries) entry.key: entry.value.toJson(),
    });
    unawaited(prefs.setString(kAvatarKeysPref, encoded));
  }

  /// Logout: drop the mapping and the decrypted images.
  void clear() {
    _entries.clear();
    _images.clear();
    _inFlight.clear();
    _failed.clear();
    _attemptAt.clear();
    final prefs = _prefs;
    if (prefs != null) unawaited(prefs.remove(kAvatarKeysPref));
  }

  // ── Fetch bookkeeping ───────────────────────────────────────────────

  bool isFailed(String fileId) => _failed.contains(fileId);

  /// Permanent failure: 404 after the 30-day TTL, sha mismatch or a bad
  /// decryption key. Never retried for this fileId.
  void markFailed(String fileId) {
    _failed.add(fileId);
  }

  /// One attempt per fileId per 10s (and never after [markFailed]).
  bool shouldAttempt(String fileId, int nowMs) {
    if (_failed.contains(fileId)) return false;
    final last = _attemptAt[fileId];
    if (last != null && nowMs - last < 10000) return false;
    if (_attemptAt.length > 256) _attemptAt.clear();
    _attemptAt[fileId] = nowMs;
    return true;
  }

  // ── Decrypted-image cache (session memory) ───────────────────────────

  Uint8List? image(String fileId) => _images[fileId];

  void putImage(String fileId, Uint8List bytes) {
    if (_images.length > 64) {
      _images.remove(_images.keys.first);
    }
    _images[fileId] = bytes;
  }

  Future<Uint8List?>? inFlight(String fileId) => _inFlight[fileId];

  void setInFlight(String fileId, Future<Uint8List?> future) {
    _inFlight[fileId] = future;
  }

  void clearInFlight(String fileId) {
    _inFlight.remove(fileId);
  }
}
