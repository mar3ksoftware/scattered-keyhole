import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isSpeakingLevel,
  pickActiveSpeaker,
  SPEAKER_LEVEL_THRESHOLD,
  watchSpeakerLevel,
} from './speaker';

test('the threshold decides who counts as speaking', () => {
  assert.equal(isSpeakingLevel(SPEAKER_LEVEL_THRESHOLD), true);
  assert.equal(isSpeakingLevel(SPEAKER_LEVEL_THRESHOLD - 0.01), false);
  assert.equal(isSpeakingLevel(Number.NaN), false);
  assert.equal(isSpeakingLevel(Infinity), false);
});

test('the loudest voice above the threshold wins', () => {
  const levels = { u1: 0.02, u2: 0.4, u3: 0.2 };
  assert.equal(pickActiveSpeaker(levels), 'u2');
});

test('ties and silence resolve to nobody', () => {
  assert.equal(pickActiveSpeaker({ u1: 0.3, u2: 0.3 }), null, 'a tie holds the floor for nobody');
  assert.equal(pickActiveSpeaker({ u1: 0.01, u2: 0.02 }), null, 'all below threshold');
  assert.equal(pickActiveSpeaker({}), null);
});

test('Map input works (the mesh controller keeps levels in a Map)', () => {
  const levels = new Map([
    ['u1', 0.5],
    ['u2', 0.1],
  ]);
  assert.equal(pickActiveSpeaker(levels), 'u1');
});

test('the analyser watch is null where WebAudio does not exist', () => {
  const stream = {} as MediaStream;
  assert.equal(
    watchSpeakerLevel(stream, () => {}),
    null,
  );
});
