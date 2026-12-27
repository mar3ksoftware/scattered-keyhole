import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPair } from './e2ee';
import { type KeySyncExport, openKeySync, sealKeySync } from './key-sync';

function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function generateEcdh(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  return {
    pub: bytesToB64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    priv: kp.privateKey,
  };
}

test('seal → open round-trips the plaintext to the recipient', async () => {
  const recipient = await generateEcdh();
  const plaintext = JSON.stringify({ hello: 'world', n: 42 });
  const sealed = await sealKeySync(plaintext, recipient.pub);
  assert.notEqual(sealed.ciphertext, btoa(plaintext));
  assert.ok(sealed.iv.length > 0);
  const opened = await openKeySync(sealed.ciphertext, sealed.iv, recipient.priv);
  assert.equal(opened, plaintext);
});

test('the blob is 65-byte ephemeral pubkey || AES-GCM ciphertext', async () => {
  const recipient = await generateEcdh();
  const sealed = await sealKeySync('x'.repeat(100), recipient.pub);
  const raw = Uint8Array.from(atob(sealed.ciphertext), (c) => c.charCodeAt(0));
  // Uncompressed P-256 point prefix, then at least the plaintext + 16-byte tag.
  assert.equal(raw[0], 0x04);
  assert.ok(raw.length >= 65 + 100 + 16);
});

test('a wrong key or tampered bytes fail to open', async () => {
  const recipient = await generateEcdh();
  const stranger = await generateEcdh();
  const sealed = await sealKeySync('secret payload', recipient.pub);

  await assert.rejects(() => openKeySync(sealed.ciphertext, sealed.iv, stranger.priv));

  // Flip one byte of the ciphertext tail (past the ephemeral pubkey).
  const raw = Uint8Array.from(atob(sealed.ciphertext), (c) => c.charCodeAt(0));
  raw[70] ^= 0xff;
  await assert.rejects(() => openKeySync(bytesToB64(raw), sealed.iv, recipient.priv));

  // Wrong IV fails the GCM tag too.
  const otherIv = btoa('different-iv!!');
  await assert.rejects(() => openKeySync(sealed.ciphertext, otherIv, recipient.priv));
});

test('a full KeySyncExport survives the pairing channel intact', async () => {
  const identity = await generateKeyPair();
  const exported = await crypto.subtle.exportKey('jwk', identity.publicKey);
  const exportedPriv = await crypto.subtle.exportKey('jwk', identity.privateKey);
  const state: KeySyncExport = {
    v: 1,
    identity: { publicKey: exported, privateKey: exportedPriv },
    peers: [
      { peer: 'bob', publicKey: 'cHVibGlj', sharedKey: 'c2hhcmVk' },
      { peer: 'carol', hybridKeys: ['aA==', 'bA=='] },
    ],
  };
  const recipient = await generateEcdh();
  const sealed = await sealKeySync(JSON.stringify(state), recipient.pub);
  const opened = JSON.parse(
    await openKeySync(sealed.ciphertext, sealed.iv, recipient.priv),
  ) as KeySyncExport;
  assert.equal(opened.v, 1);
  assert.deepEqual(opened.identity.publicKey, state.identity.publicKey);
  assert.deepEqual(opened.peers, state.peers);
});
