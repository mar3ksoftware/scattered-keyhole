import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../utils/polls.dart';
import '../theme/app_theme.dart';

/// Spec D: `0 votes` / `1 vote` / `N votes`.
String formatVoteCount(int total) {
  if (total == 1) return '1 vote';
  return '$total votes';
}

/// Share of the votes [votes] holds, rounded like the web `Math.round`
/// (`0` while nobody voted) — spec D `NN%`.
int pollPercent(int votes, int total) {
  if (total == 0) return 0;
  return ((votes / total) * 100).round();
}

/// Vote options with percentage bars and the footer count — the native
/// counterpart of the web `PollBubble` (C3/C4 + Item 12.3). Props-driven
/// so widget tests can render any tally state without a controller.
///
/// Item 12.3 modes: single/quiz tap-to-vote, multi checkboxes + submit,
/// ranked tap-order + submit (Borda points), quiz reveal after close.
class PollBubble extends StatefulWidget {
  const PollBubble({
    super.key,
    required this.poll,
    required this.tallies,
    required this.closed,
    required this.myUsername,
    required this.canVote,
    required this.canClose,
    this.onVote,
    this.onClose,
  });

  /// The decrypted poll definition (question + options + mode).
  final PollDefinition poll;

  /// Voter username → cast ballot (index / set / ranking — Item 12.3).
  final Map<String, PollBallot> tallies;

  /// Whether the poll was closed — tallies stay, voting stops (C4).
  final bool closed;

  /// Our username, used to highlight our own ballot; null when signed out.
  final String? myUsername;

  /// False when closed or the message is a tombstone.
  final bool canVote;

  /// Author-only close affordance (B3).
  final bool canClose;

  final void Function(PollBallot ballot)? onVote;
  final VoidCallback? onClose;

  @override
  State<PollBubble> createState() => _PollBubbleState();
}

class _PollBubbleState extends State<PollBubble> {
  /// Item 12.3: pending selections — checkbox set (multi) and tap order
  /// (ranked); both reset after a successful submit.
  final List<int> _multi = <int>[];
  final List<int> _rank = <int>[];

  @override
  Widget build(BuildContext context) {
    final poll = widget.poll;
    final mode = poll.mode;
    final tally = tallyPoll(mode, poll.options.length, widget.tallies);
    final total = tally.total;
    final myBallot = widget.myUsername == null
        ? null
        : widget.tallies[widget.myUsername];
    final isMulti = mode == 'multi';
    final isRanked = mode == 'ranked';
    final revealed = widget.closed && mode == 'quiz';
    final verdict = revealed ? isQuizAnswerCorrect(poll, myBallot) : null;

    return ConstrainedBox(
      constraints: const BoxConstraints(minWidth: 180),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  poll.question,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                    height: 1.35,
                    color: AppColors.textBody,
                  ),
                ),
              ),
              if (mode != 'single') ...[
                const SizedBox(width: 6),
                _ModeChip(label: mode),
              ],
            ],
          ),
          const SizedBox(height: 8),
          for (var index = 0; index < poll.options.length; index++)
            if (isMulti)
              _buildMultiRow(index, tally.perOption[index], total)
            else if (isRanked)
              _buildRankedRow(index, tally.perOption[index], total)
            else
              _PollOption(
                label: poll.options[index],
                percent: pollPercent(tally.perOption[index], total),
                mine: myBallot == index,
                correct: revealed && poll.correct?.contains(index) == true,
                wrong: revealed && myBallot == index && poll.correct?.contains(index) != true,
                enabled: widget.canVote && widget.onVote != null,
                closed: widget.closed,
                onTap: widget.onVote == null
                    ? null
                    : () => widget.onVote!(index),
              ),
          if (isMulti && widget.canVote && widget.onVote != null) ...[
            const SizedBox(height: 4),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  '${_multi.length} selected',
                  style: const TextStyle(fontSize: 12, color: AppColors.textMuted),
                ),
                TextButton(
                  key: const Key('poll-multi-submit'),
                  onPressed: _multi.isEmpty
                      ? null
                      : () {
                          widget.onVote!(List<int>.unmodifiable(_multi));
                          setState(_multi.clear);
                        },
                  child: const Text('Submit vote', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
          ],
          if (isRanked && widget.canVote && widget.onVote != null) ...[
            const SizedBox(height: 4),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: Text(
                    _rank.length == poll.options.length
                        ? 'Ranking complete'
                        : 'Rank all ${poll.options.length} options (${_rank.length} done)',
                    style: const TextStyle(fontSize: 12, color: AppColors.textMuted),
                  ),
                ),
                TextButton(
                  onPressed: _rank.isEmpty
                      ? null
                      : () => setState(_rank.clear),
                  child: const Text('Clear', style: TextStyle(fontSize: 12)),
                ),
                TextButton(
                  key: const Key('poll-ranked-submit'),
                  onPressed: _rank.length == poll.options.length
                      ? () {
                          widget.onVote!(List<int>.unmodifiable(_rank));
                          setState(_rank.clear);
                        }
                      : null,
                  child: const Text('Submit ranking', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
          ],
          const SizedBox(height: 6),
          Text(
            formatVoteCount(total),
            style: const TextStyle(fontSize: 12, color: AppColors.textMuted),
          ),
          if (verdict == true)
            const Padding(
              padding: EdgeInsets.only(top: 2),
              child: Text(
                'You answered correctly',
                style: TextStyle(fontSize: 12, color: AppColors.online),
              ),
            ),
          if (verdict == false)
            const Padding(
              padding: EdgeInsets.only(top: 2),
              child: Text(
                'You answered incorrectly',
                style: TextStyle(fontSize: 12, color: AppColors.danger),
              ),
            ),
          if (widget.closed)
            const Padding(
              padding: EdgeInsets.only(top: 2),
              child: Text(
                'Poll closed',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: AppColors.textSecondary,
                ),
              ),
            ),
          if (widget.canClose && widget.onClose != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  key: const Key('poll-close-button'),
                  onPressed: widget.onClose,
                  child: const Text('Close poll', style: TextStyle(fontSize: 12)),
                ),
              ),
            ),
        ],
      ),
    );
  }

  /// Multi row: checkbox + label + `N · NN%`.
  Widget _buildMultiRow(int index, int votes, int total) {
    final checked = _multi.contains(index);
    final percent = pollPercent(votes, total);
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: !widget.canVote || widget.onVote == null
            ? null
            : () => setState(() {
                  checked ? _multi.remove(index) : _multi.add(index);
                }),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: checked ? AppColors.accentTint : AppColors.fill,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: checked ? AppColors.accentBorder : AppColors.border,
            ),
          ),
          child: Row(
            children: [
              Icon(
                checked ? Icons.check_box : Icons.check_box_outline_blank,
                size: 16,
                color: checked ? AppColors.accent : AppColors.textMuted,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  widget.poll.options[index],
                  style: const TextStyle(fontSize: 13, color: AppColors.textBody),
                ),
              ),
              if (total > 0)
                Text(
                  '$votes · $percent%',
                  style: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textSecondary,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// Ranked row: order badge + label + Borda points.
  Widget _buildRankedRow(int index, int points, int total) {
    final position = _rank.indexOf(index);
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: !widget.canVote || widget.onVote == null
            ? null
            : () => setState(() {
                  position == -1 ? _rank.add(index) : _rank.remove(index);
                }),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: position != -1 ? AppColors.accentTint : AppColors.fill,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: position != -1 ? AppColors.accentBorder : AppColors.border,
            ),
          ),
          child: Row(
            children: [
              Container(
                width: 20,
                height: 20,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: position != -1 ? AppColors.accent : AppColors.surface,
                ),
                child: Text(
                  position != -1 ? '${position + 1}' : '',
                  style: const TextStyle(
                    fontSize: 10,
                    fontWeight: FontWeight.bold,
                    color: Colors.white,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  widget.poll.options[index],
                  style: const TextStyle(fontSize: 13, color: AppColors.textBody),
                ),
              ),
              if (total > 0)
                Text(
                  '$points pts',
                  style: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textSecondary,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Small mode badge next to the question (`quiz` / `multiple` / `ranked`).
class _ModeChip extends StatelessWidget {
  const _ModeChip({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.accentTint,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: AppColors.accentBorder),
      ),
      child: Text(
        label,
        style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w600),
      ),
    );
  }
}

/// One tappable vote row: label, `NN%` and a slim progress bar.
class _PollOption extends StatelessWidget {
  const _PollOption({
    required this.label,
    required this.percent,
    required this.mine,
    required this.correct,
    required this.wrong,
    required this.enabled,
    required this.closed,
    required this.onTap,
  });

  final String label;
  final int percent;
  final bool mine;

  /// Quiz reveal: the marked-correct row (green) and our wrong pick (red).
  final bool correct;
  final bool wrong;
  final bool enabled;
  final bool closed;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final highlight = mine || correct;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: enabled ? onTap : null,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: correct
                ? AppColors.online.withValues(alpha: 0.15)
                : wrong
                ? AppColors.danger.withValues(alpha: 0.15)
                : mine
                ? AppColors.accentTint
                : AppColors.fill,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: correct
                  ? AppColors.online
                  : wrong
                  ? AppColors.danger
                  : mine
                  ? AppColors.accentBorder
                  : closed
                  ? AppColors.border
                  : AppColors.border.withValues(alpha: 0.7),
            ),
          ),
          child: Opacity(
            opacity: closed ? 0.75 : 1,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        correct ? '$label · correct' : label,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: highlight ? FontWeight.w600 : FontWeight.w400,
                          color: AppColors.textBody,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      '$percent%',
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: LinearProgressIndicator(
                    value: percent / 100,
                    minHeight: 6,
                    backgroundColor: AppColors.surface,
                    valueColor: AlwaysStoppedAnimation<Color>(
                      mine ? AppColors.accentSoft : AppColors.accent,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
