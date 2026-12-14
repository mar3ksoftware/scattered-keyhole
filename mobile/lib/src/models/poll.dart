import 'json_utils.dart';

/// Item 12.3: ballot shape per mode — single/quiz store the chosen index,
/// multi a set of indices, ranked the full preference order. Exactly one
/// rides the wire, chosen by the envelope's mode.
typedef PollBallot = Object;

/// A poll definition carried inside the E2EE plaintext envelope (spec B1):
/// the question plus the ordered option labels that vote indices point at.
/// Item 12.3 adds the ballot `mode` and the quiz `correct` set.
class PollDefinition {
  const PollDefinition({
    required this.question,
    required this.options,
    this.mode = 'single',
    this.correct,
  });

  /// Envelope rules: `q` 1..200 chars (raw length, no trim), `o` 2..10
  /// entries of 1..60 chars, unique by exact string match, `m` one of the
  /// four modes (absent → `single`), `c` an in-range unique index list for
  /// quizzes. Any failure returns null so the receiver renders the message
  /// as raw text.
  static PollDefinition? fromEnvelope(Map<String, dynamic> fields) {
    final question = fields['q'];
    if (question is! String || question.isEmpty || question.length > 200) {
      return null;
    }

    final options = fields['o'];
    if (options is! List) return null;
    if (options.length < 2 || options.length > 10) return null;

    final parsed = <String>[];
    for (final option in options) {
      if (option is! String || option.isEmpty || option.length > 60) {
        return null;
      }
      parsed.add(option);
    }
    if (parsed.toSet().length != parsed.length) return null;

    // Ballot mode: unknown values degrade to 'single' (never reject the
    // message — a newer sender must not break older receivers).
    const modes = <String>{'single', 'multi', 'quiz', 'ranked'};
    final rawMode = fields['m'];
    final mode = rawMode is String && modes.contains(rawMode)
        ? rawMode
        : 'single';

    // Quiz correct set: only meaningful for quiz mode; malformed or
    // out-of-range entries drop the whole set (poll still renders).
    List<int>? correct;
    final rawCorrect = fields['c'];
    if (mode == 'quiz' && rawCorrect is List && rawCorrect.isNotEmpty) {
      final indices = <int>{};
      var valid = true;
      for (final entry in rawCorrect) {
        if (entry is! int || entry < 0 || entry >= parsed.length) {
          valid = false;
          break;
        }
        indices.add(entry);
      }
      if (valid && indices.isNotEmpty) {
        correct = indices.toList(growable: false)..sort();
      }
    }

    return PollDefinition(
      question: question,
      options: List<String>.unmodifiable(parsed),
      mode: mode,
      correct: correct == null ? null : List<int>.unmodifiable(correct),
    );
  }

  /// [fromEnvelope] for an already-decoded JSON object.
  static PollDefinition? fromJson(Map<String, dynamic> fields) =>
      fromEnvelope(fields);

  /// Alias kept for the message-model call sites.
  static PollDefinition? tryFromJson(Object? json) => json is Map<String, dynamic>
      ? fromEnvelope(json)
      : null;

  final String question;
  final List<String> options;

  /// `'single' | 'multi' | 'quiz' | 'ranked'`.
  final String mode;

  /// Quiz-only: option indices marked correct (empty → never revealed).
  final List<int>? correct;

  Map<String, dynamic> toEnvelope() => <String, dynamic>{
    'q': question,
    'o': options,
    if (mode != 'single') 'm': mode,
    if (mode == 'quiz' && correct != null && correct!.isNotEmpty)
      'c': correct,
  };

  /// Stored-message serialization (same fields as the envelope).
  Map<String, dynamic> toJson() => toEnvelope();
}

/// Outbound `poll:vote` payload (spec B3) — exactly one of
/// `option`/`options`/`order`, chosen by the poll's mode.
class PollVotePayload {
  const PollVotePayload({
    required this.pollId,
    this.option,
    this.options,
    this.order,
    this.to,
    this.groupId,
  });

  final String pollId;

  /// Chosen option index (single/quiz), 0..9.
  final int? option;

  /// Chosen indices (multi).
  final List<int>? options;

  /// Full preference order (ranked).
  final List<int>? order;
  final String? to;
  final String? groupId;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (to != null) 'to': to,
    if (groupId != null) 'groupId': groupId,
    'pollId': pollId,
    if (option != null) 'option': option,
    if (options != null) 'options': options,
    if (order != null) 'order': order,
  };
}

/// Outbound `poll:close` payload (spec B3).
class PollClosePayload {
  const PollClosePayload({required this.pollId, this.to, this.groupId});

  final String pollId;
  final String? to;
  final String? groupId;

  Map<String, dynamic> toJson() => <String, dynamic>{
    if (to != null) 'to': to,
    if (groupId != null) 'groupId': groupId,
    'pollId': pollId,
  };
}

/// Pull a ballot out of a relayed vote, matched to the mode this client
/// knows from the envelope; null when the field for the mode is absent.
PollBallot? pollBallotFromWire(String mode, Map<String, dynamic> json) {
  if (mode == 'multi') {
    final raw = json['options'];
    if (raw is! List) return null;
    final indices = <int>[];
    for (final entry in raw) {
      if (entry is! int) return null;
      indices.add(entry);
    }
    return List<int>.unmodifiable(indices);
  }
  if (mode == 'ranked') {
    final raw = json['order'];
    if (raw is! List) return null;
    final indices = <int>[];
    for (final entry in raw) {
      if (entry is! int) return null;
      indices.add(entry);
    }
    return List<int>.unmodifiable(indices);
  }
  final raw = json['option'];
  return raw is int ? raw : null;
}

/// Inbound `poll:voted` relay — the send payload plus the voter (`u`).
class PollVotedPayload {
  PollVotedPayload({
    required this.pollId,
    required this.u,
    this.option,
    this.options,
    this.order,
    this.to,
    this.groupId,
  });

  factory PollVotedPayload.fromJson(Map<String, dynamic> json) {
    return PollVotedPayload(
      pollId: readString(json['pollId']),
      option: json['option'] is int ? json['option'] as int : null,
      options: json['options'] is List
          ? (json['options'] as List)
                .whereType<int>()
                .toList(growable: false)
          : null,
      order: json['order'] is List
          ? (json['order'] as List)
                .whereType<int>()
                .toList(growable: false)
          : null,
      u: readString(json['u']),
      to: json['to'] is String ? json['to'] as String : null,
      groupId: json['groupId'] is String ? json['groupId'] as String : null,
    );
  }

  final String pollId;
  final int? option;
  final List<int>? options;
  final List<int>? order;
  final String u;
  final String? to;
  final String? groupId;

  /// The ballot as a plain map, for [pollBallotFromWire].
  Map<String, dynamic> get ballotJson => <String, dynamic>{
    if (option != null) 'option': option,
    if (options != null) 'options': options,
    if (order != null) 'order': order,
  };
}

/// Inbound `poll:closed` relay — the send payload plus the closer (`u`).
class PollClosedPayload {
  const PollClosedPayload({
    required this.pollId,
    required this.u,
    this.to,
    this.groupId,
  });

  factory PollClosedPayload.fromJson(Map<String, dynamic> json) {
    return PollClosedPayload(
      pollId: readString(json['pollId']),
      u: readString(json['u']),
      to: json['to'] is String ? json['to'] as String : null,
      groupId: json['groupId'] is String ? json['groupId'] as String : null,
    );
  }

  final String pollId;
  final String u;
  final String? to;
  final String? groupId;
}
