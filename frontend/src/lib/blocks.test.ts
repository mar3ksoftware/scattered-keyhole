import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { addBlocked, isBlocked, readBlocked, removeBlocked } from './blocks';

// Minimal localStorage stand-in: node has no persistent localStorage in
// the test runner, and blocks.ts must work against the real one in a
// browser (it degrades to an in-memory no-op when the API is absent).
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

test('block list adds, checks, removes and persists', () => {
  g.localStorage = stub;
  assert.deepEqual(readBlocked(), []);
  assert.deepEqual(addBlocked('mallory'), ['mallory']);
  assert.equal(isBlocked('mallory', readBlocked()), true);
  assert.equal(isBlocked('bob', readBlocked()), false);
  // Duplicate add is a no-op.
  assert.equal(addBlocked('mallory'), null);
  assert.deepEqual(readBlocked(), ['mallory']);
  // Persisted across a fresh read (same storage).
  assert.deepEqual(readBlocked(), ['mallory']);
  assert.deepEqual(removeBlocked('mallory'), []);
  assert.equal(isBlocked('mallory', readBlocked()), false);
  assert.equal(removeBlocked('mallory'), null);
});

test('corrupt storage degrades to an empty list', () => {
  g.localStorage = stub;
  memory.set('sk.blocked', '{not json');
  assert.deepEqual(readBlocked(), []);
  memory.set('sk.blocked', '{"not":"an array"}');
  assert.deepEqual(readBlocked(), []);
  memory.set('sk.blocked', JSON.stringify(['alice', 7, '', null]));
  assert.deepEqual(readBlocked(), ['alice']);
});

test('works with no localStorage at all (never throws)', () => {
  delete g.localStorage;
  assert.deepEqual(readBlocked(), []);
  // Nothing persists without storage: add reports the list it would have
  // written, remove finds nothing stored.
  assert.deepEqual(addBlocked('eve'), ['eve']);
  assert.deepEqual(readBlocked(), []);
  assert.equal(removeBlocked('eve'), null);
});
