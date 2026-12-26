import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearLinkedDevice,
  getDeviceId,
  linkedDeviceId,
  loadLinkedDevice,
  loginMessage,
  saveLinkedDevice,
} from './device-id';

// localStorage does not exist under node --test — install a Map-backed shim
// before the first storage touch.
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value);
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
};

test('getDeviceId is generated once and stays stable', () => {
  const first = getDeviceId();
  assert.match(first, /^dev_[A-Za-z0-9_-]+$/);
  assert.equal(getDeviceId(), first);
  assert.equal(store.get('sk.deviceId'), first);
});

test('getDeviceId survives storage failures (private mode)', () => {
  const original = (globalThis as { localStorage?: unknown }).localStorage;
  try {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
      removeItem() {
        throw new Error('blocked');
      },
    };
    const first = getDeviceId();
    assert.match(first, /^dev_/);
    assert.equal(getDeviceId(), first);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = original;
  }
});

test('linkedDeviceId matches the backend formula', async () => {
  const encPub = 'A'.repeat(88);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encPub));
  let binary = '';
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  const expected = `dev_${btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
    .slice(0, 22)}`;
  assert.equal(await linkedDeviceId(encPub), expected);
  // Deterministic: same input, same row address.
  assert.equal(await linkedDeviceId(encPub), await linkedDeviceId(encPub));
  assert.notEqual(await linkedDeviceId(encPub), await linkedDeviceId(`${encPub}x`));
});

test('loginMessage has the exact signed format', () => {
  assert.equal(loginMessage('dev_abc', 123), 'sk-device-login:v1:dev_abc:123');
});

test('linked device record round-trips and clears', () => {
  const record = {
    deviceId: 'dev_linked1',
    username: 'alice',
    cert: '{"v":1}',
    sigPrivJwk: { kty: 'EC', crv: 'P-256', d: 'x', x: 'y' },
  };
  saveLinkedDevice(record);
  assert.deepEqual(loadLinkedDevice(), record);
  clearLinkedDevice();
  assert.equal(loadLinkedDevice(), null);
});

test('corrupt linked records are ignored', () => {
  store.set('sk.linkedDevice', 'not-json');
  assert.equal(loadLinkedDevice(), null);
  store.set('sk.linkedDevice', JSON.stringify({ deviceId: 42 }));
  assert.equal(loadLinkedDevice(), null);
  clearLinkedDevice();
});
