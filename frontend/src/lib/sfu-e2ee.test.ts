import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSfuE2eeOptions,
  decideSfuKeyAction,
  decodeSfuKeyEnvelope,
  encodeSfuKeyEnvelope,
  generateSfuKeyBytes,
  pickSfuKeyOwner,
  SFU_KEY_BYTES,
  shouldAdoptSfuKey,
} from './sfu-e2ee';

test('generated keys are 32 fresh random bytes', () => {
  const a = generateSfuKeyBytes();
  const b = generateSfuKeyBytes();
  assert.equal(a.byteLength, SFU_KEY_BYTES);
  assert.notDeepEqual([...a], [...b]);
});

test('the key owner is the lexicographically smallest identity', () => {
  assert.equal(pickSfuKeyOwner(['u9', 'u2', 'u5']), 'u2');
  assert.equal(pickSfuKeyOwner(['bob']), 'bob');
  assert.equal(pickSfuKeyOwner([]), null);
});

test('only the owner generates, holders re-sync, everyone else waits', () => {
  const key = generateSfuKeyBytes();
  // Owner with no key yet → generate.
  const generate = decideSfuKeyAction('u1', ['u1', 'u2'], null);
  assert.equal(generate.kind, 'generate');
  if (generate.kind === 'generate') assert.equal(generate.key.byteLength, SFU_KEY_BYTES);

  // Non-owner with no key → wait for the fan-out.
  assert.deepEqual(decideSfuKeyAction('u2', ['u1', 'u2'], null), { kind: 'wait' });

  // Any current holder re-fans-out on membership change — even a non-owner
  // that adopted the key — so late joiners converge.
  const state = { key, generator: 'u1' };
  assert.deepEqual(decideSfuKeyAction('u1', ['u1', 'u2', 'u3'], state), { kind: 'sync' });
  assert.deepEqual(decideSfuKeyAction('u2', ['u1', 'u2', 'u3'], state), { kind: 'sync' });
});

test('adoption only ever moves to a strictly smaller generator id', () => {
  const current = { key: generateSfuKeyBytes(), generator: 'm' };
  assert.equal(shouldAdoptSfuKey(null, 'z'), true, 'the first key always adopts');
  assert.equal(shouldAdoptSfuKey(current, 'a'), true);
  assert.equal(shouldAdoptSfuKey(current, 'm'), false, 'equal ids must not flap');
  assert.equal(shouldAdoptSfuKey(current, 'z'), false, 'a larger id loses the race');
});

test('the key envelope round-trips and rejects malformed frames', () => {
  const key = generateSfuKeyBytes();
  const decoded = decodeSfuKeyEnvelope(encodeSfuKeyEnvelope(key, 'u1'));
  assert.ok(decoded !== null);
  assert.equal(decoded.generator, 'u1');
  assert.deepEqual([...decoded.key], [...key]);

  assert.equal(decodeSfuKeyEnvelope('not json'), null);
  assert.equal(decodeSfuKeyEnvelope(JSON.stringify({ k: 1, by: 2 })), null);
  // Wrong key length is never a valid SFU key.
  assert.equal(decodeSfuKeyEnvelope(JSON.stringify({ k: 'YWJj', by: 'u1' })), null);
});

test('the e2ee options pass the provider and worker through untouched', () => {
  const keyProvider = { setKey: async () => {} };
  const worker = { postMessage: () => {} } as unknown as Worker;
  const options = buildSfuE2eeOptions({ keyProvider, worker });
  assert.equal(options.keyProvider, keyProvider);
  assert.equal(options.worker, worker);
});
