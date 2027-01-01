import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  clearPanicPin,
  deleteE2eeDb,
  hasPanicPin,
  isPanicUnlock,
  matchesPanicPin,
  setPanicPin,
  WIPED_LOCAL_STORAGE_KEYS,
  wipeLocalIdentity,
} from './panic-pin';

// Minimal localStorage stand-in (same shape as blocks.test.ts): node has
// no persistent localStorage, and the lib degrades to a no-op without it.
const memory = new Map<string, string>();
const stub = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memory.set(key, value);
  },
  removeItem: (key: string) => {
    memory.delete(key);
  },
  clear: () => {
    memory.clear();
  },
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
} as Storage;

const g = globalThis as { localStorage?: Storage };
const original = g.localStorage;

afterEach(() => {
  memory.clear();
  if (original === undefined) delete g.localStorage;
  else g.localStorage = original;
});

test('arm → match → clear round-trips', async () => {
  g.localStorage = stub;
  assert.equal(hasPanicPin(), false);
  assert.equal(await matchesPanicPin('4242'), false, 'nothing armed');

  await setPanicPin('4242');
  assert.equal(hasPanicPin(), true);
  assert.equal(await matchesPanicPin('4242'), true);
  assert.equal(await matchesPanicPin('4243'), false, 'a near miss fails');
  assert.equal(await matchesPanicPin('1234'), false);

  clearPanicPin();
  assert.equal(hasPanicPin(), false);
  assert.equal(await matchesPanicPin('4242'), false);
});

test('the PIN itself is never stored and every arm salts anew', async () => {
  g.localStorage = stub;
  await setPanicPin('9876');
  const first = memory.get('sk.panicPin') ?? '';
  assert.ok(first.length > 0);
  assert.equal(first.includes('9876'), false, 'no plaintext PIN on disk');

  await setPanicPin('9876');
  const second = memory.get('sk.panicPin') ?? '';
  assert.notEqual(first, second, 'fresh salt + hash per arm');
  assert.equal(await matchesPanicPin('9876'), true);
});

test('malformed PINs are refused', async () => {
  g.localStorage = stub;
  for (const bad of ['123', '1234567', 'abcd', '', '12 34']) {
    await assert.rejects(() => setPanicPin(bad), /4-6 digits/, bad);
  }
  assert.equal(hasPanicPin(), false);
});

test('isPanicUnlock needs an empty password AND an armed match', async () => {
  g.localStorage = stub;
  assert.equal(await isPanicUnlock('', '4242'), false, 'nothing armed');

  await setPanicPin('4242');
  assert.equal(await isPanicUnlock('', '4242'), true);
  assert.equal(
    await isPanicUnlock('hunter2', '4242'),
    false,
    'a password present means a real sign-in, never a wipe',
  );
  assert.equal(await isPanicUnlock('', '0000'), false, 'wrong PIN');
  assert.equal(await isPanicUnlock('', ''), false);
});

test('a corrupt record never matches', async () => {
  g.localStorage = stub;
  memory.set('sk.panicPin', 'not json');
  assert.equal(hasPanicPin(), false);
  assert.equal(await matchesPanicPin('4242'), false);

  memory.set('sk.panicPin', JSON.stringify({ v: 2, salt: 'aa', hash: 'bb' }));
  assert.equal(hasPanicPin(), false, 'unknown version is rejected');
  assert.equal(await matchesPanicPin('4242'), false);
});

test('the wipe drops account keys and keeps device prefs + the duress path', async () => {
  g.localStorage = stub;
  for (const key of WIPED_LOCAL_STORAGE_KEYS) memory.set(key, 'account-data');
  memory.set('sk.theme', 'dark');
  memory.set('sk.privacyMode', '1');
  await setPanicPin('4242');

  await wipeLocalIdentity();

  for (const key of WIPED_LOCAL_STORAGE_KEYS) {
    assert.equal(memory.has(key), false, `${key} must be gone`);
  }
  assert.equal(memory.get('sk.theme'), 'dark', 'device preference survives');
  assert.equal(memory.has('sk.panicPin'), true, 'the duress path stays armed');
  assert.equal(await matchesPanicPin('4242'), true);
});

test('every entry point degrades to a no-op without storage', async () => {
  delete g.localStorage;
  assert.equal(hasPanicPin(), false);
  assert.equal(await matchesPanicPin('4242'), false);
  assert.equal(await isPanicUnlock('', '4242'), false);
  await setPanicPin('4242');
  clearPanicPin();
  await wipeLocalIdentity();
  // node has no indexedDB: the store delete resolves immediately.
  await deleteE2eeDb();
});
