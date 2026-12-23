// ── Active-speaker analysis (Item 13, decision 5) ─────────────────────────
//
// Client-side only: nothing about speaking ever reaches the wire. Mesh
// mobile polls WebRTC stats for inbound audio levels; SFU rooms read
// LiveKit's own audio levels. The pure helpers below carry the unit tests.

/// Levels below this (0..1) never hold the floor.
const double speakerLevelThreshold = 0.08;

bool isSpeakingLevel(double level, [double threshold = speakerLevelThreshold]) =>
    level.isFinite && level >= threshold;

/// Highest-level speaker above the threshold wins; ties resolve to nobody
/// (a tie means nobody clearly holds the floor).
String? pickActiveSpeaker(
  Map<String, double> levels, [
  double threshold = speakerLevelThreshold,
]) {
  String? best;
  var bestLevel = threshold;
  var tie = false;
  levels.forEach((userId, level) {
    if (!isSpeakingLevel(level, threshold)) return;
    if (level > bestLevel) {
      best = userId;
      bestLevel = level;
      tie = false;
    } else if (level == bestLevel && best != null) {
      tie = true;
    }
  });
  return tie ? null : best;
}
