import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fallbackRandomUUID, fallbackSubtle, installInsecureCrypto } from './insecure-crypto';

const subtle = fallbackSubtle;
const native = crypto.subtle;

function u8(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
}

function eq(a: ArrayBuffer | Uint8Array, b: ArrayBuffer | Uint8Array): void {
  assert.deepEqual(u8(a), u8(b));
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

test('randomUUID produces RFC 4122 v4 identifiers', () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const id = fallbackRandomUUID();
    assert.match(id, re);
    assert.equal(seen.has(id), false);
    seen.add(id);
  }
});

test('digest SHA-256 matches native WebCrypto', async () => {
  const data = new TextEncoder().encode('scattered-keyhole');
  const [a, b] = await Promise.all([
    subtle.digest('SHA-256', data),
    native.digest('SHA-256', data),
  ]);
  eq(a, b);
});

test('ECDH derives identical shared secrets across implementations', async () => {
  const pairA = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const pairB = await native.generateKey(ECDH, true, ['deriveBits']);

  const pubARaw = await subtle.exportKey('raw', pairA.publicKey);
  const pubBRaw = await native.exportKey('raw', pairB.publicKey);
  assert.equal(u8(pubARaw).length, 65);
  assert.equal(u8(pubARaw)[0], 0x04);

  // fallback(privA, pubB) must equal native(privA, pubB) and the reverse.
  const pubBForFallback = await subtle.importKey('raw', pubBRaw, ECDH, true, []);
  const privAForNative = await native.importKey(
    'jwk',
    await subtle.exportKey('jwk', pairA.privateKey),
    ECDH,
    true,
    ['deriveBits'],
  );
  const sharedFallback = await subtle.deriveBits(
    { name: 'ECDH', public: pubBForFallback },
    pairA.privateKey,
    256,
  );
  const sharedNative = await native.deriveBits(
    { name: 'ECDH', public: await native.importKey('raw', pubBRaw, ECDH, true, []) },
    privAForNative,
    256,
  );
  eq(sharedFallback, sharedNative);
});

test('HKDF-SHA256 with empty salt matches native WebCrypto', async () => {
  const ikm = crypto.getRandomValues(new Uint8Array(32));
  const salt = new Uint8Array(0);
  const info = new TextEncoder().encode('scattered-keyhole-e2ee-v1');
  const [a, b] = await Promise.all([
    subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      await subtle.importKey('raw', ikm, { name: 'HKDF' }, false, ['deriveBits']),
      256,
    ),
    native.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      await native.importKey('raw', ikm, { name: 'HKDF' }, false, ['deriveBits']),
      256,
    ),
  ]);
  eq(a, b);
});

test('AES-256-GCM ciphertext is interoperable both directions', async () => {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode('cross-implementation payload');

  const keyF = await subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const keyN = await native.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);

  const ctF = await subtle.encrypt({ name: 'AES-GCM', iv }, keyF, plaintext);
  const ctN = await native.encrypt({ name: 'AES-GCM', iv }, keyN, plaintext);
  assert.equal(u8(ctF).length, plaintext.length + 16);

  eq(await native.decrypt({ name: 'AES-GCM', iv }, keyN, ctF), plaintext);
  eq(await subtle.decrypt({ name: 'AES-GCM', iv }, keyF, ctN), plaintext);

  const foreignIv = crypto.getRandomValues(new Uint8Array(12));
  const foreignCt = await native.encrypt({ name: 'AES-GCM', iv: foreignIv }, keyN, plaintext);
  await assert.rejects(
    () => subtle.decrypt({ name: 'AES-GCM', iv }, keyF, foreignCt),
    (err: unknown) => err instanceof Error && err.name === 'OperationError',
  );
});

test('JWK export round-trips through native importKey and back', async () => {
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const jwk = await subtle.exportKey('jwk', pair.publicKey);
  assert.equal(jwk.kty, 'EC');
  assert.equal(jwk.crv, 'P-256');
  assert.equal(typeof jwk.x, 'string');
  assert.equal(typeof jwk.y, 'string');

  const importedByNative = await native.importKey('jwk', jwk, ECDH, true, []);
  const rawFromNative = await native.exportKey('raw', importedByNative);
  eq(rawFromNative, await subtle.exportKey('raw', pair.publicKey));

  const privJwk = await subtle.exportKey('jwk', pair.privateKey);
  assert.equal(typeof privJwk.d, 'string');
  // Native import of the private JWK must yield the same shared secret as ours.
  const privByNative = await native.importKey('jwk', privJwk, ECDH, true, ['deriveBits']);
  const peerPair = await native.generateKey(ECDH, true, ['deriveBits']);
  const peerPubForNative = peerPair.publicKey;
  const peerPubForFallback = await subtle.importKey(
    'raw',
    await native.exportKey('raw', peerPubForNative),
    ECDH,
    true,
    [],
  );
  eq(
    await native.deriveBits({ name: 'ECDH', public: peerPubForNative }, privByNative, 256),
    await subtle.deriveBits({ name: 'ECDH', public: peerPubForFallback }, pair.privateKey, 256),
  );

  // Native JWK → fallback import must also work (session restore path).
  const nativePair = await native.generateKey(ECDH, true, ['deriveBits']);
  const nativeJwk = await native.exportKey('jwk', nativePair.publicKey);
  const byFallback = await subtle.importKey('jwk', nativeJwk, ECDH, true, []);
  eq(
    await subtle.exportKey('raw', byFallback),
    await native.exportKey('raw', nativePair.publicKey),
  );
});

test('invalid key material is rejected', async () => {
  await assert.rejects(() => subtle.importKey('raw', new Uint8Array(64), ECDH, true, []));
  await assert.rejects(() => subtle.importKey('raw', new Uint8Array(65), ECDH, true, []));
  await assert.rejects(() =>
    subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' }, ECDH, true, []),
  );
});

// ── ECDSA P-256 (Item 14 pairing / device:login on plain HTTP) ──────────

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDSA_SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const;

test('ECDSA fallback signatures verify natively and vice versa', async () => {
  const msg = new TextEncoder().encode('sk-device-login:v1:dev_test:1700000000000');

  // Fallback signs → native verifies (pairing cert / device:login path).
  const fbPair = (await subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  const fbSig = await subtle.sign(ECDSA_SHA256, fbPair.privateKey, msg);
  assert.equal(u8(fbSig).length, 64);
  const nativePub = await native.importKey(
    'raw',
    await subtle.exportKey('raw', fbPair.publicKey),
    ECDSA,
    false,
    ['verify'],
  );
  assert.equal(await native.verify(ECDSA_SHA256, nativePub, fbSig, msg), true);

  // Native signs → fallback verifies (cross-implementation acceptance).
  const nativePair = (await native.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  const nativeSig = await native.sign(ECDSA_SHA256, nativePair.privateKey, msg);
  const fbPub = await subtle.importKey(
    'raw',
    await native.exportKey('raw', nativePair.publicKey),
    ECDSA,
    false,
    ['verify'],
  );
  assert.equal(await subtle.verify(ECDSA_SHA256, fbPub, nativeSig, msg), true);

  // Tampered message and tampered signature both fail closed.
  assert.equal(
    await subtle.verify(ECDSA_SHA256, fbPub, nativeSig, new TextEncoder().encode('other')),
    false,
  );
  const bad = Uint8Array.from(u8(nativeSig));
  bad[0] ^= 0x01;
  assert.equal(await subtle.verify(ECDSA_SHA256, fbPub, bad, msg), false);
});

test('ECDSA JWK and raw export/import round-trip across implementations', async () => {
  const fbPair = (await subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;

  // Private JWK: fallback → native import → sign → fallback verify.
  const privJwk = await subtle.exportKey('jwk', fbPair.privateKey);
  assert.equal(privJwk.kty, 'EC');
  assert.equal(privJwk.crv, 'P-256');
  assert.equal(typeof privJwk.d, 'string');
  const nativePriv = await native.importKey('jwk', privJwk, ECDSA, false, ['sign']);
  const msg = new TextEncoder().encode('cert body');
  const sigFromNative = await native.sign(ECDSA_SHA256, nativePriv, msg);
  assert.equal(await subtle.verify(ECDSA_SHA256, fbPair.publicKey, sigFromNative, msg), true);

  // Public JWK: native export → fallback import → verify native signature.
  const nativePair = (await native.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pubJwk = await native.exportKey('jwk', nativePair.publicKey);
  const fbPub = await subtle.importKey('jwk', pubJwk, ECDSA, false, ['verify']);
  const nativeSig = await native.sign(
    ECDSA_SHA256,
    nativePair.privateKey,
    new TextEncoder().encode('x'),
  );
  assert.equal(
    await subtle.verify(ECDSA_SHA256, fbPub, nativeSig, new TextEncoder().encode('x')),
    true,
  );

  // Raw 65-byte public point matches in both directions.
  const fbRaw = await subtle.exportKey('raw', fbPair.publicKey);
  assert.equal(u8(fbRaw).length, 65);
  const nativePubFromRaw = await native.importKey('raw', fbRaw, ECDSA, false, ['verify']);
  const fbSig2 = await subtle.sign(ECDSA_SHA256, fbPair.privateKey, new TextEncoder().encode('x'));
  assert.equal(
    await native.verify(ECDSA_SHA256, nativePubFromRaw, fbSig2, new TextEncoder().encode('x')),
    true,
  );
  const nativeRaw = await native.exportKey('raw', nativePair.publicKey);
  const fbPubFromRaw = await subtle.importKey('raw', nativeRaw, ECDSA, true, ['verify']);
  eq(await subtle.exportKey('raw', fbPubFromRaw), nativeRaw);
});

test('ECDSA rejects wrong usages, curves and hashes', async () => {
  const pair = (await subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  await assert.rejects(() =>
    subtle.sign({ name: 'ECDSA', hash: 'SHA-512' }, pair.privateKey, new Uint8Array([1])),
  );
  await assert.rejects(() =>
    subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign']),
  );
  // An ECDH key cannot sign; an ECDSA key cannot derive.
  const ecdh = await subtle.generateKey(ECDH, true, ['deriveBits']);
  await assert.rejects(() => subtle.sign(ECDSA_SHA256, ecdh.privateKey, new Uint8Array([1])));
  await assert.rejects(() =>
    subtle.deriveBits({ name: 'ECDH', public: pair.publicKey }, pair.privateKey, 256),
  );
});

test('installInsecureCrypto patches only what is missing', () => {
  const bare: { subtle?: unknown; randomUUID?: () => string } = {};
  installInsecureCrypto(bare);
  assert.equal(typeof bare.subtle, 'object');
  assert.equal(typeof bare.randomUUID, 'function');

  const working = {
    subtle: { generateKey: () => undefined },
    randomUUID: () => 'native',
  };
  const sentinel = working.subtle;
  installInsecureCrypto(working);
  assert.equal(working.subtle, sentinel);
  assert.equal(working.randomUUID(), 'native');
});
