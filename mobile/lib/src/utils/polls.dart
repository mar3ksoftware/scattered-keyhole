// ── Item 12.3: client-side poll tallying ──
// The server only shape-validates ballots; every count is computed here
// from the E2EE envelope each client already holds. Dart counterpart of
// `frontend/src/lib/polls.ts`.

import '../models/poll.dart';

/// Per-option display values plus the voter denominator.
class PollTally {
  const PollTally({required this.perOption, required this.total});

  /// Vote counts (single/multi/quiz) or Borda points (ranked).
  final List<int> perOption;

  /// Voters who cast a valid ballot — the percent denominator.
  final int total;
}

bool _isIndex(Object? value, int optionCount) =>
    value is int && value >= 0 && value < optionCount;

/// Validate a ballot against the envelope only the client can see.
/// Returns false when the shape or the caps do not fit the poll's mode —
/// callers refuse to send such a ballot (the server cannot see `n`).
bool validateBallot(String mode, int optionCount, PollBallot? ballot) {
  if (mode == 'multi') {
    if (ballot is! List || ballot.isEmpty || ballot.length > optionCount) {
      return false;
    }
    for (final index in ballot) {
      if (!_isIndex(index, optionCount)) return false;
    }
    return ballot.toSet().length == ballot.length;
  }
  if (mode == 'ranked') {
    if (ballot is! List || ballot.length != optionCount) return false;
    for (final index in ballot) {
      if (!_isIndex(index, optionCount)) return false;
    }
    return ballot.toSet().length == ballot.length;
  }
  // single / quiz: exactly one in-range index.
  return _isIndex(ballot, optionCount);
}

void _addBallot(
  String mode,
  int optionCount,
  PollBallot ballot,
  List<int> perOption,
) {
  if (mode == 'ranked') {
    if (ballot is! List) return;
    for (var position = 0; position < ballot.length; position += 1) {
      final index = ballot[position];
      if (_isIndex(index, optionCount)) {
        perOption[index as int] += optionCount - 1 - position;
      }
    }
    return;
  }
  if (mode == 'multi') {
    if (ballot is! List) return;
    for (final index in ballot) {
      if (_isIndex(index, optionCount)) perOption[index as int] += 1;
    }
    return;
  }
  if (_isIndex(ballot, optionCount)) perOption[ballot as int] += 1;
}

/// Full tally over every recorded ballot. Invalid leftovers (from an older
/// client or a changed envelope) are skipped rather than throwing.
PollTally tallyPoll(
  String mode,
  int optionCount,
  Map<String, PollBallot> tallies,
) {
  final perOption = List<int>.filled(optionCount, 0);
  var total = 0;
  for (final ballot in tallies.values) {
    if (!validateBallot(mode, optionCount, ballot)) continue;
    _addBallot(mode, optionCount, ballot, perOption);
    total += 1;
  }
  return PollTally(perOption: perOption, total: total);
}

/// Quiz answer check used after `poll:closed` reveals the correct set.
/// null when the poll is not a quiz or carries no correct answers.
bool? isQuizAnswerCorrect(PollDefinition poll, PollBallot? ballot) {
  final correct = poll.correct;
  if (poll.mode != 'quiz' || correct == null || correct.isEmpty) return null;
  if (ballot is! int) return false;
  return correct.contains(ballot);
}
