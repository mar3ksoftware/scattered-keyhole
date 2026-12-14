import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildInviteLink,
  generateInviteKey,
  inviteKeyHash,
  parseInviteLink,
  renderInviteQr,
} from './invite';

const ROOM = '3f0a1b2c-0000-4000-8000-000000000001';
const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // 43 base64url chars

test('build/parse round-trips room and key', () => {
  const link = buildInviteLink(ROOM, KEY);
  assert.equal(link, `sk://join?room=${ROOM}&key=${KEY}`);
  assert.deepEqual(parseInviteLink(link), { room: ROOM, key: KEY });
});

test('raw ?join= query string and full URL unwrap to the same link', () => {
  const link = buildInviteLink(ROOM, KEY);
  assert.deepEqual(parseInviteLink(`?join=${encodeURIComponent(link)}`), {
    room: ROOM,
    key: KEY,
  });
  assert.deepEqual(parseInviteLink(`https://chat.example/?join=${encodeURIComponent(link)}`), {
    room: ROOM,
    key: KEY,
  });
});

test('malformed inputs reject without throwing', () => {
  const rejects = [
    '',
    '   ',
    'sk://join',
    'sk://join?',
    'sk://join?room=only',
    `sk://join?key=${KEY}`,
    // key must be exactly 43 base64url chars.
    `sk://join?room=${ROOM}&key=short`,
    `sk://join?room=${ROOM}&key=${`${KEY}A`}`,
    `sk://join?room=${ROOM}&key=${KEY}!`,
    `sk://join?room=&key=${KEY}`,
    // Unknown scheme, nested join, duplicated fields.
    `https://join?room=${ROOM}&key=${KEY}`,
    `?join=${encodeURIComponent(`?join=${encodeURIComponent(buildInviteLink(ROOM, KEY))}`)}`,
    `sk://join?room=${ROOM}&room=x&key=${KEY}`,
    `sk://join?room=%ZZ&key=${KEY}`,
    'x'.repeat(3000),
  ];
  for (const input of rejects) {
    assert.equal(parseInviteLink(input), null, `should reject: ${input.slice(0, 60)}`);
  }
});

test('unknown query params are tolerated (forward compatible)', () => {
  const link = `sk://join?room=${ROOM}&key=${KEY}&v=2`;
  assert.deepEqual(parseInviteLink(link), { room: ROOM, key: KEY });
});

test('generated key is 43-char base64url and hashes to a matching digest', async () => {
  const key = generateInviteKey();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  const hash = await inviteKeyHash(key);
  assert.match(hash, /^[A-Za-z0-9_-]{43}$/);
  // Hash of the same key is stable; hash of another key is not.
  assert.equal(await inviteKeyHash(key), hash);
  assert.notEqual(await inviteKeyHash(generateInviteKey()), hash);
});

test('QR renders a PNG data URL carrying the invite link', async () => {
  const link = buildInviteLink(ROOM, KEY);
  const dataUrl = await renderInviteQr(link);
  assert.ok(dataUrl.startsWith('data:image/png;base64,'), dataUrl.slice(0, 40));
  assert.ok(dataUrl.length > 500);
});
