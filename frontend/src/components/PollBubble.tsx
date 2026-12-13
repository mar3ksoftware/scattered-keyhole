import { useState } from 'react';
import { useChat } from '../context/ChatContext';
import { isQuizAnswerCorrect, tallyPoll } from '../lib/polls';
import type {
  ConversationTarget,
  DecryptedGroupMessage,
  DecryptedMessage,
  PollMode,
} from '../types';

type PollBubbleProps = {
  readonly message: DecryptedMessage | DecryptedGroupMessage;
  readonly target: ConversationTarget;
};

// Spec D: `0 votes` / `1 vote` / `N votes`.
function formatVoteCount(total: number): string {
  if (total === 1) return '1 vote';
  return `${total} votes`;
}

// Item 12.3: mode-aware voting. single/quiz = click to vote; multi =
// checkboxes + submit; ranked = click-order + submit (Borda points).
// Tallying stays client-side — the server only relays ballot shapes.
export function PollBubble({ message, target }: PollBubbleProps) {
  const { user, polls, votePoll, closePoll } = useChat();
  const [multiSelection, setMultiSelection] = useState<number[]>([]);
  const [rankOrder, setRankOrder] = useState<number[]>([]);

  const poll = message.poll;
  if (poll === null) return null;

  const mode: PollMode = poll.mode ?? 'single';
  const state = polls[message.id] ?? { tallies: {}, closed: false };
  const { tallies, closed } = state;
  const { perOption, total } = tallyPoll(poll, tallies);
  const myBallot = user !== null ? tallies[user.username] : undefined;
  // Tombstoned polls never render here; a closed one keeps its tallies but
  // disables every voting control (C3/C4).
  const canVote = !closed && !message.deleted;
  const canClose = message.isOwn && !closed && !message.deleted;
  const isMulti = mode === 'multi';
  const isRanked = mode === 'ranked';
  const showPoints = isRanked;
  const correctVerdict = mode === 'quiz' && closed ? isQuizAnswerCorrect(poll, myBallot) : null;

  const toggleMulti = (index: number) => {
    setMultiSelection((current) =>
      current.includes(index)
        ? current.filter((i) => i !== index)
        : [...current, index].sort((a, b) => a - b),
    );
  };

  const clickRanked = (index: number) => {
    setRankOrder((current) =>
      current.includes(index) ? current.filter((i) => i !== index) : [...current, index],
    );
  };

  const submitMulti = () => {
    if (multiSelection.length === 0) return;
    votePoll(target, message.id, multiSelection);
    setMultiSelection([]);
  };

  const submitRanked = () => {
    if (rankOrder.length !== poll.options.length) return;
    votePoll(target, message.id, rankOrder);
    setRankOrder([]);
  };

  return (
    <div className="flex min-w-56 flex-col gap-2">
      <p className="text-sm font-semibold break-words">
        {poll.question}
        {mode === 'quiz' && (
          <span className="ml-2 rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-300">
            quiz
          </span>
        )}
        {isMulti && (
          <span className="ml-2 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
            multiple
          </span>
        )}
        {isRanked && (
          <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
            ranked
          </span>
        )}
      </p>

      <div className="flex flex-col gap-1.5">
        {poll.options.map((option, index) => {
          const votes = perOption[index] ?? 0;
          const percent = total === 0 ? 0 : Math.round((votes / total) * 100);
          const rankPosition = rankOrder.indexOf(index);
          const mine = Array.isArray(myBallot) ? myBallot.includes(index) : myBallot === index;
          const isCorrect = poll.correct?.includes(index) === true;
          const revealed = mode === 'quiz' && closed;

          if (isMulti) {
            const checked = multiSelection.includes(index);
            return (
              <label
                key={option}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${
                  checked
                    ? 'border-indigo-300/80 bg-indigo-400/30'
                    : 'border-white/10 bg-black/20 hover:border-white/25 hover:bg-black/30'
                } ${!canVote ? 'cursor-default opacity-75' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!canVote}
                  onChange={() => toggleMulti(index)}
                  className="h-4 w-4 rounded border-zinc-400 accent-indigo-500"
                />
                <span className="min-w-0 flex-1 break-words text-sm">{option}</span>
                {total > 0 && (
                  <span className="shrink-0 text-xs font-semibold tabular-nums">
                    {votes} · {percent}%
                  </span>
                )}
              </label>
            );
          }

          if (isRanked) {
            return (
              <button
                key={option}
                type="button"
                onClick={() => canVote && clickRanked(index)}
                disabled={!canVote}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-default ${
                  rankPosition !== -1
                    ? 'border-amber-300/80 bg-amber-400/25'
                    : 'border-white/10 bg-black/20 hover:border-white/25 hover:bg-black/30'
                } ${closed ? 'opacity-75' : ''}`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                    rankPosition !== -1 ? 'bg-amber-500 text-white' : 'bg-white/10 text-zinc-400'
                  }`}
                  aria-hidden="true"
                >
                  {rankPosition !== -1 ? rankPosition + 1 : ''}
                </span>
                <span className="min-w-0 flex-1 break-words text-sm">{option}</span>
                {showPoints && total > 0 && (
                  <span className="shrink-0 text-xs font-semibold tabular-nums">{votes} pts</span>
                )}
              </button>
            );
          }

          // single + quiz: one click = one vote (radio semantics).
          return (
            <button
              key={option}
              type="button"
              onClick={() => canVote && votePoll(target, message.id, index)}
              disabled={!canVote}
              className={`rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-default ${
                revealed && isCorrect
                  ? 'border-emerald-400/70 bg-emerald-500/20'
                  : revealed && mine && !isCorrect
                    ? 'border-rose-400/70 bg-rose-500/20'
                    : mine
                      ? 'border-indigo-300/80 bg-indigo-400/30'
                      : 'border-white/10 bg-black/20 hover:border-white/25 hover:bg-black/30'
              } ${closed ? 'opacity-75' : ''}`}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className={`min-w-0 break-words text-sm ${mine ? 'font-medium' : ''}`}>
                  {option}
                  {revealed && isCorrect && (
                    <span className="ml-1.5 text-xs text-emerald-300">correct</span>
                  )}
                </span>
                <span className="shrink-0 text-xs font-semibold tabular-nums">{percent}%</span>
              </span>
              <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-black/30">
                <span
                  className="block h-full rounded-full bg-indigo-300/90"
                  style={{ width: `${percent}%` }}
                />
              </span>
            </button>
          );
        })}
      </div>

      {/* Multi submit */}
      {isMulti && canVote && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-500">
            {multiSelection.length} selected
          </span>
          <button
            type="button"
            onClick={submitMulti}
            disabled={multiSelection.length === 0}
            className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
          >
            Submit vote
          </button>
        </div>
      )}

      {/* Ranked submit / clear */}
      {isRanked && canVote && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-500">
            {rankOrder.length === poll.options.length
              ? 'Ranking complete'
              : `Rank all ${poll.options.length} options (${rankOrder.length} done)`}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setRankOrder([])}
              disabled={rankOrder.length === 0}
              className="rounded-md border border-white/25 px-2.5 py-1 text-xs font-medium transition-colors hover:bg-white/10 disabled:opacity-50"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={submitRanked}
              disabled={rankOrder.length !== poll.options.length}
              className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
            >
              Submit ranking
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-0.5 text-xs">
        <span>{formatVoteCount(total)}</span>
        {correctVerdict === true && (
          <span className="text-emerald-400">You answered correctly</span>
        )}
        {correctVerdict === false && (
          <span className="text-rose-400">You answered incorrectly</span>
        )}
        {/* An extra footer line — the vote count above stays (C4). */}
        {closed && <span className="font-medium">Poll closed</span>}
      </div>

      {canClose && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => closePoll(target, message.id)}
            className="rounded-md border border-white/25 px-2.5 py-1 text-xs font-medium transition-colors hover:bg-white/10"
          >
            Close poll
          </button>
        </div>
      )}
    </div>
  );
}
