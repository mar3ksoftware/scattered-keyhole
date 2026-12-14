// ── Item 12.3: client-side poll tallying ──
// The server only shape-validates ballots; every count is computed here
// from the E2EE envelope each client already holds.

import type {
  PollBallot,
  PollDefinition,
  PollMode,
  PollVotedPayload,
  PollVotePayload,
} from '../types';

export type PollTally = {
  // Per-option display value: vote counts (single/multi/quiz) or Borda
  // points (ranked).
  readonly perOption: readonly number[];
  // Voters who cast a valid ballot — the percent denominator.
  readonly total: number;
};

function isIndex(value: unknown, optionCount: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < optionCount;
}

// Validate a ballot against the envelope only the client can see.
// Returns null when the shape or the caps do not fit the poll's mode —
// callers refuse to send such a ballot (the server cannot see `n`).
export function validateBallot(mode: PollMode, optionCount: number, ballot: PollBallot): boolean {
  if (mode === 'multi') {
    if (!Array.isArray(ballot) || ballot.length < 1 || ballot.length > optionCount) return false;
    if (!ballot.every((i) => isIndex(i, optionCount))) return false;
    return new Set(ballot).size === ballot.length;
  }
  if (mode === 'ranked') {
    if (!Array.isArray(ballot) || ballot.length !== optionCount) return false;
    if (!ballot.every((i) => isIndex(i, optionCount))) return false;
    return new Set(ballot).size === ballot.length;
  }
  // single / quiz: exactly one in-range index.
  return isIndex(ballot, optionCount);
}

// Count one ballot into per-option totals (multi counts each choice;
// ranked adds Borda score n-1-p at position p).
function addBallot(
  mode: PollMode,
  optionCount: number,
  ballot: PollBallot,
  perOption: number[],
): void {
  const bump = (index: number) => {
    perOption[index] = (perOption[index] ?? 0) + 1;
  };
  if (mode === 'ranked') {
    if (!Array.isArray(ballot)) return;
    for (let position = 0; position < ballot.length; position += 1) {
      const index = ballot[position];
      if (isIndex(index, optionCount))
        perOption[index] = (perOption[index] ?? 0) + optionCount - 1 - position;
    }
    return;
  }
  if (mode === 'multi') {
    if (!Array.isArray(ballot)) return;
    for (const index of ballot) {
      if (isIndex(index, optionCount)) bump(index);
    }
    return;
  }
  if (isIndex(ballot, optionCount)) bump(ballot);
}

// Full tally over every recorded ballot. Invalid leftovers (from an older
// client or a changed envelope) are skipped rather than throwing.
export function tallyPoll(
  poll: Pick<PollDefinition, 'mode' | 'options'>,
  tallies: Readonly<Record<string, PollBallot>>,
): PollTally {
  const mode: PollMode = poll.mode ?? 'single';
  const optionCount = poll.options.length;
  const perOption = new Array<number>(optionCount).fill(0);
  let total = 0;
  for (const ballot of Object.values(tallies)) {
    if (!validateBallot(mode, optionCount, ballot)) continue;
    addBallot(mode, optionCount, ballot, perOption);
    total += 1;
  }
  return { perOption, total };
}

// Quiz answer check used after `poll:closed` reveals `c`.
export function isQuizAnswerCorrect(
  poll: Pick<PollDefinition, 'mode' | 'correct'>,
  ballot: PollBallot | undefined,
): boolean | null {
  if (poll.mode !== 'quiz' || poll.correct === undefined || poll.correct.length === 0) return null;
  if (typeof ballot !== 'number') return false;
  return poll.correct.includes(ballot);
}

// Outgoing wire shape: exactly one of option/options/order, chosen by mode.
export function ballotToWire(
  mode: PollMode,
  ballot: PollBallot,
): Pick<PollVotePayload, 'option' | 'options' | 'order'> {
  if (mode === 'multi') return { options: ballot as readonly number[] };
  if (mode === 'ranked') return { order: ballot as readonly number[] };
  return { option: ballot as number };
}

// Inverse on receive: pull the ballot out of a relayed vote, matched to
// the mode this client knows from the envelope; null when absent.
export function wireToBallot(
  mode: PollMode,
  payload: Pick<PollVotedPayload, 'option' | 'options' | 'order'>,
): PollBallot | null {
  if (mode === 'multi') return Array.isArray(payload.options) ? payload.options : null;
  if (mode === 'ranked') return Array.isArray(payload.order) ? payload.order : null;
  return typeof payload.option === 'number' ? payload.option : null;
}
