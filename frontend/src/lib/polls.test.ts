import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isQuizAnswerCorrect, tallyPoll, validateBallot } from './polls';

const THREE = ['a', 'b', 'c'];

test('single mode counts one option per voter', () => {
  const { perOption, total } = tallyPoll(
    { options: THREE },
    { alice: 0, bob: 2, carol: 0, dave: 1 },
  );
  assert.deepEqual(perOption, [2, 1, 1]);
  assert.equal(total, 4);
});

test('multi mode counts each chosen option, invalid ballots skipped', () => {
  const { perOption, total } = tallyPoll(
    { mode: 'multi', options: THREE },
    {
      alice: [0, 1],
      bob: [1],
      // Invalid leftovers: out of range, duplicate, wrong shape.
      carol: [0, 0],
      dave: 9,
      eve: 'x' as unknown as number,
    },
  );
  assert.deepEqual(perOption, [1, 2, 0]);
  assert.equal(total, 2);
});

test('ranked mode applies Borda counting (n-1-p per position)', () => {
  const { perOption, total } = tallyPoll(
    { mode: 'ranked', options: THREE },
    {
      alice: [0, 1, 2], // a=2, b=1, c=0
      bob: [2, 0, 1], // c=2, a=1, b=0
    },
  );
  // a: 2+1=3, b: 1+0=1, c: 0+2=2
  assert.deepEqual(perOption, [3, 1, 2]);
  assert.equal(total, 2);
});

test('quiz mode tallies like single', () => {
  const { perOption, total } = tallyPoll(
    { mode: 'quiz', options: THREE, correct: [1] },
    { alice: 1, bob: 0 },
  );
  assert.deepEqual(perOption, [1, 1, 0]);
  assert.equal(total, 2);
});

test('validateBallot enforces mode caps the server cannot see', () => {
  // single/quiz: exactly one in-range index.
  assert.equal(validateBallot('single', 3, 2), true);
  assert.equal(validateBallot('single', 3, 3), false);
  assert.equal(validateBallot('single', 3, [0]), false);
  // multi: 1..n distinct in-range.
  assert.equal(validateBallot('multi', 3, [0, 2]), true);
  assert.equal(validateBallot('multi', 3, []), false);
  assert.equal(validateBallot('multi', 3, [0, 0]), false);
  assert.equal(validateBallot('multi', 3, [0, 3]), false);
  assert.equal(validateBallot('multi', 3, 1), false);
  // ranked: full permutation of all n options.
  assert.equal(validateBallot('ranked', 3, [2, 0, 1]), true);
  assert.equal(validateBallot('ranked', 3, [2, 0]), false);
  assert.equal(validateBallot('ranked', 3, [0, 1, 1]), false);
});

test('quiz reveal marks right and wrong answers', () => {
  const poll = { mode: 'quiz' as const, correct: [1] };
  assert.equal(isQuizAnswerCorrect(poll, 1), true);
  assert.equal(isQuizAnswerCorrect(poll, 0), false);
  assert.equal(isQuizAnswerCorrect(poll, undefined), false);
  // Not a quiz / no key revealed: no verdict.
  assert.equal(isQuizAnswerCorrect({ mode: 'single' }, 1), null);
  assert.equal(isQuizAnswerCorrect({ mode: 'quiz' }, 1), null);
});
