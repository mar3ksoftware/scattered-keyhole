// ── Item 12.4: device-local block list ──
// Purely client-side: stored in shared_preferences, never synced, server
// sees nothing. A blocked user's inbound DMs and group messages are
// dropped at receive; outbound DMs to a blocked user are refused.
// Dart counterpart of `frontend/src/lib/blocks.ts`.

import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

const _storageKey = 'sk.blocked';

/// Reads the persisted block list; corrupt or absent data yields [].
Future<List<String>> readBlocked() async {
  final prefs = await SharedPreferences.getInstance();
  final raw = prefs.getString(_storageKey);
  if (raw == null) return <String>[];
  try {
    final parsed = jsonDecode(raw);
    if (parsed is! List) return <String>[];
    return parsed
        .whereType<String>()
        .where((entry) => entry.isNotEmpty)
        .toList(growable: false);
  } catch (_) {
    return <String>[];
  }
}

/// Writes [usernames] back to storage (single call, full replace).
Future<void> writeBlocked(List<String> usernames) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString(_storageKey, jsonEncode(usernames));
}

/// Adds [username]; returns the updated list, or null when already there.
Future<List<String>?> addBlocked(String username) async {
  final current = await readBlocked();
  if (current.contains(username)) return null;
  final next = <String>[...current, username];
  await writeBlocked(next);
  return next;
}

/// Removes [username]; returns the updated list, or null when absent.
Future<List<String>?> removeBlocked(String username) async {
  final current = await readBlocked();
  if (!current.contains(username)) return null;
  final next = current.where((entry) => entry != username).toList();
  await writeBlocked(next);
  return next;
}

bool isBlocked(String username, List<String> blocked) =>
    blocked.contains(username);
