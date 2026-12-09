import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { CONSTANTS } from '../types';
import {
  avatarVersion,
  clearAvatarStore,
  decryptAvatar,
  encryptAvatar,
  fetchAvatarUrl,
  getAvatar,
  ingestAvatarEnvelope,
  parseAvatarEnvelope,
  prepareAvatar,
  putAvatar,
  removeAvatar,
  uploadAvatar,
  wrapAvatarEnvelope,
} from './avatar';
import { parseEnvelope } from './envelope';
import { MediaError } from './media';

const FILE_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const K = btoa('avatar-key-32-bytes-padded!!!!');
const I = btoa('avatar-iv-12b');
const S = btoa('avatar-sha256-digest-bytes-here!!');

function entry(ts: number, f: string = FILE_ID) {
  return { f, k: K, i: I, s: S, ts };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  clearAvatarStore();
});
beforeEach(() => {
  clearAvatarStore();
});

// ── Envelope wire ──────────────────────────────────────────────────────

test('avatar envelope round-trips through wrap and parse', () => {
  const source = entry(1_000);
  const parsed = parseAvatarEnvelope(wrapAvatarEnvelope(source));
  assert.deepEqual(parsed, source);
});

test('clear envelope is { f: "" } and parses back as a clear', () => {
  const wire = wrapAvatarEnvelope({ f: '', k: '', i: '', s: '', ts: 2_000 });
  assert.equal(wire, '{"t":"avatar","b":{"f":"","ts":2000}}');
  assert.deepEqual(parseAvatarEnvelope(wire), { f: '', k: '', i: '', s: '', ts: 2_000 });
});

test('malformed avatar envelopes are rejected, never half-parsed', () => {
  const bad: readonly string[] = [
    'not json',
    '{"t":"text","b":"hi"}',
    '{"t":"avatar"}',
    '{"t":"avatar","b":null}',
    '{"t":"avatar","b":{"f":"x"}}', // no ts
    '{"t":"avatar","b":{"f":"x","ts":"1000"}}', // ts not a number
    '{"t":"avatar","b":{"f":"x","ts":0}}', // ts not positive
    '{"t":"avatar","b":{"f":1,"ts":1000}}', // f not a string
    '{"t":"avatar","b":{"f":"x","ts":1000}}', // missing k/i/s
    `{"t":"avatar","b":{"f":"${FILE_ID}","k":"!!!","i":"${I}","s":"${S}","ts":1000}}`, // bad base64
  ];
  for (const plaintext of bad) {
    assert.equal(parseAvatarEnvelope(plaintext), null, plaintext);
  }
});

test('parseEnvelope reports a valid avatar as kind avatar, malformed as raw', () => {
  const parsed = parseEnvelope(wrapAvatarEnvelope(entry(1_000)));
  assert.equal(parsed.kind, 'avatar');
  if (parsed.kind === 'avatar') assert.deepEqual(parsed.entry, entry(1_000));

  const malformed = parseEnvelope('{"t":"avatar","b":{}}');
  assert.equal(malformed.kind, 'raw');
});

// ── Local mapping (divert + last-wins + bound) ────────────────────────

test('ingest diverts avatar envelopes into the mapping and refuses others', () => {
  assert.equal(ingestAvatarEnvelope('{"t":"text","b":"hello"}', 'bob'), false);
  assert.equal(getAvatar('bob'), undefined);

  assert.equal(ingestAvatarEnvelope(wrapAvatarEnvelope(entry(1_000)), 'bob'), true);
  assert.deepEqual(getAvatar('bob'), entry(1_000));
});

test('mapping is last-wins by ts: older announcements never clobber', () => {
  ingestAvatarEnvelope(wrapAvatarEnvelope(entry(2_000, 'aaa-uuid-here')), 'bob');
  // Older ts with a different fileId must be ignored.
  ingestAvatarEnvelope(wrapAvatarEnvelope(entry(1_000, 'old-uuid-here')), 'bob');
  assert.equal(getAvatar('bob')?.f, 'aaa-uuid-here');
  // Newer ts wins.
  ingestAvatarEnvelope(wrapAvatarEnvelope(entry(3_000, 'new-uuid-here')), 'bob');
  assert.equal(getAvatar('bob')?.f, 'new-uuid-here');
});

test('a clear drops the mapping unless a newer avatar exists', () => {
  putAvatar('bob', entry(2_000));
  // Older clear must not remove the newer avatar.
  ingestAvatarEnvelope(wrapAvatarEnvelope({ f: '', k: '', i: '', s: '', ts: 1_000 }), 'bob');
  assert.equal(getAvatar('bob')?.f, FILE_ID);
  // Newer clear removes it.
  ingestAvatarEnvelope(wrapAvatarEnvelope({ f: '', k: '', i: '', s: '', ts: 3_000 }), 'bob');
  assert.equal(getAvatar('bob'), undefined);
});

test('mapping is bounded to 100 entries, oldest ts evicted first', () => {
  for (let index = 1; index <= 101; index++) {
    putAvatar(`user${index}`, entry(index));
  }
  assert.equal(getAvatar('user1'), undefined);
  assert.equal(getAvatar('user2')?.ts, 2);
  assert.equal(getAvatar('user101')?.ts, 101);
});

test('removeAvatar and clearAvatarStore drop state and bump the store', () => {
  putAvatar('bob', entry(1_000));
  const before = avatarVersion();
  removeAvatar('bob');
  assert.equal(getAvatar('bob'), undefined);
  assert.ok(avatarVersion() > before);
  putAvatar('carol', entry(1_000));
  clearAvatarStore();
  assert.equal(getAvatar('carol'), undefined);
});

// ── Pipeline: fail closed, encrypt, upload ─────────────────────────────

test('prepareAvatar fails closed on empty, oversized or wrong-type files', async () => {
  await assert.rejects(
    prepareAvatar(new File([], 'a.jpg', { type: 'image/jpeg' })),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Could not process that file.',
  );
  await assert.rejects(
    prepareAvatar(new File([new Uint8Array([1, 2, 3])], 'a.gif', { type: 'image/gif' })),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Please choose a JPG, PNG or WebP image.',
  );
  const oversized = new Uint8Array(CONSTANTS.MAX_MEDIA_BYTES + 1);
  await assert.rejects(
    prepareAvatar(new File([oversized], 'big.jpg', { type: 'image/jpeg' })),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'File is too large (16 MB max).',
  );
});

test('prepareAvatar fails closed when no image decoder exists (node)', async () => {
  // Node has no createImageBitmap/canvas: the pipeline must refuse rather
  // than passthrough the input bytes.
  await assert.rejects(
    prepareAvatar(new File([new Uint8Array([1, 2, 3, 4])], 'a.jpg', { type: 'image/jpeg' })),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Could not process that file.',
  );
});

// A browser-only assertion: the re-encode IS the EXIF scrub. Skipped in the
// node test run (no canvas), kept as the executable spec of that guarantee.
test('re-encoded avatar output carries no EXIF markers', {
  skip: typeof createImageBitmap === 'undefined',
}, async () => {
  // 1x1 JPEG with an APP1 Exif segment injected after SOI.
  const jpeg = atob(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
      'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwh' +
      'MjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAAR' +
      'CAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRE' +
      'AAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2Jygg' +
      'kKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhI' +
      'WGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+' +
      'Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAt' +
      'REAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLR' +
      'ChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6' +
      'goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna' +
      '4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==',
  );
  const bytes = new Uint8Array(jpeg.length);
  for (let index = 0; index < jpeg.length; index++) bytes[index] = jpeg.charCodeAt(index);
  const exifPayload = new Uint8Array([...new TextEncoder().encode('Exif\0\0'), 0, 0, 0, 0]);
  const segmentLength = exifPayload.length + 2;
  const withExif = new Uint8Array(6 + exifPayload.length + bytes.length);
  withExif.set([0xff, 0xd8, 0xff, 0xe1, (segmentLength >> 8) & 0xff, segmentLength & 0xff]);
  withExif.set(exifPayload, 6);
  withExif.set(bytes, 6 + exifPayload.length);

  const output = await prepareAvatar(new File([withExif], 'x.jpg', { type: 'image/jpeg' }));
  for (let index = 0; index < output.length - 1; index++) {
    assert.ok(
      !(output[index] === 0xff && output[index + 1] === 0xe1),
      'output still contains an APP1/EXIF marker',
    );
  }
  assert.ok(!new TextDecoder('latin1').decode(output).includes('Exif'));
});

test('encryptAvatar/decryptAvatar round-trip and reject tampering', async () => {
  const plain = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const encrypted = await encryptAvatar(plain);
  const asEntry = {
    f: FILE_ID,
    k: encrypted.key,
    i: encrypted.iv,
    s: encrypted.sha256,
    ts: 1_000,
  };

  const opened = await decryptAvatar(asEntry, encrypted.ciphertext);
  assert.ok(opened !== null);
  assert.deepEqual([...opened], [...plain]);

  // Flipping a ciphertext byte breaks the GCM tag / sha check.
  const tampered = new Uint8Array(encrypted.ciphertext);
  tampered[0] ^= 0xff;
  assert.equal(await decryptAvatar(asEntry, tampered), null);

  // A wrong digest (attacker swapped the mapping) fails closed too.
  assert.equal(await decryptAvatar({ ...asEntry, s: S }, encrypted.ciphertext), null);
});

test('uploadAvatar PUTs ciphertext to /avatar/:id with the bearer token', async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response('{}', { status: 201 });
  }) as typeof fetch;

  const ciphertext = new Uint8Array([9, 8, 7]);
  await uploadAvatar(FILE_ID, ciphertext, 'tok-123');

  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith(`/avatar/${FILE_ID}`));
  assert.equal(calls[0].init?.method, 'PUT');
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer tok-123');
  assert.equal(headers.get('content-type'), 'application/octet-stream');
});

test('uploadAvatar fails closed on missing token, network error and non-2xx', async () => {
  const ciphertext = new Uint8Array([1]);
  await assert.rejects(
    uploadAvatar(FILE_ID, ciphertext, ''),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Not connected. Please try again.',
  );

  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  await assert.rejects(
    uploadAvatar(FILE_ID, ciphertext, 'tok'),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Upload failed. Please try again.',
  );

  globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
  await assert.rejects(
    uploadAvatar(FILE_ID, ciphertext, 'tok'),
    (error: unknown) =>
      error instanceof MediaError && error.message === 'Upload failed. Please try again.',
  );
});

// ── Fetch + decrypt ────────────────────────────────────────────────────

test('fetchAvatarUrl decrypts, caches per fileId and fails closed', async () => {
  const plain = new Uint8Array([5, 5, 5, 5]);
  const encrypted = await encryptAvatar(plain);
  const asEntry = {
    f: FILE_ID,
    k: encrypted.key,
    i: encrypted.iv,
    s: encrypted.sha256,
    ts: 1_000,
  };

  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    return new Response(encrypted.ciphertext, { status: 200 });
  }) as typeof fetch;

  const url = await fetchAvatarUrl(asEntry, 'tok');
  assert.ok(typeof url === 'string' && url.startsWith('blob:'));
  // Cached: a second call does not hit the network again.
  const again = await fetchAvatarUrl(asEntry, 'tok');
  assert.equal(again, url);
  assert.equal(fetches, 1);

  // Missing token or cleared entry -> null (letter placeholder stays).
  assert.equal(await fetchAvatarUrl(asEntry, ''), null);
  assert.equal(await fetchAvatarUrl({ ...asEntry, f: '' }, 'tok'), null);

  // Gone blob (404 after the 30-day TTL) -> null.
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
  assert.equal(await fetchAvatarUrl({ ...asEntry, f: 'other-uuid' }, 'tok'), null);
});
