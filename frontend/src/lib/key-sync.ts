// ── Item 14: key-sync channel for device pairing ───────────────────────
// The primary exports its full E2EE session state and seals it to the
// secondary's fresh pairing encPub: ephemeral ECDH → HKDF → AES-GCM
// (existing utilities). The ephemeral private key is discarded after
// sealing, so the pairing channel is forward-secret. Wire shape of the
// opaque blob: base64(65-byte raw ephemeral P-256 pubkey || AES-GCM ct).

import {
  deriveSharedKeyBits,
  decrypt as e2eeDecrypt,
  encrypt as e2eeEncrypt,
  generateKeyPair,
  importAesKey,
  importPublicKey,
} from './e2ee';

export type KeySyncPeerRecord = {
  readonly peer: string;
  readonly publicKey?: string;
  readonly sharedKey?: string;
  readonly hybridKeys?: readonly string[];
};

export type KeySyncExport = {
  readonly v: 1;
  // The primary's durable identity — the linked device adopts it, so peers
  // keep encrypting to the same public key (no wire change anywhere).
  readonly identity: { readonly publicKey: JsonWebKey; readonly privateKey: JsonWebKey };
  // ML-KEM-768 keypair (base64 raw), when the primary has one.
  readonly pq?: { readonly publicKey: string; readonly privateKey: string };
  readonly peers: readonly KeySyncPeerRecord[];
};

function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Seal plaintext to a recipient's raw/base64 ECDH public key.
export async function sealKeySync(
  plaintext: string,
  encPubB64: string,
): Promise<{ readonly ciphertext: string; readonly iv: string }> {
  const ephemeral = await generateKeyPair();
  const theirPub = await importPublicKey(encPubB64);
  const bits = await deriveSharedKeyBits(ephemeral.privateKey, theirPub);
  const key = await importAesKey(bits);
  const sealed = await e2eeEncrypt(plaintext, key);
  const ephPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const ctRaw = b64ToBytes(sealed.ciphertext);
  const combined = new Uint8Array(ephPubRaw.length + ctRaw.length);
  combined.set(ephPubRaw, 0);
  combined.set(ctRaw, ephPubRaw.length);
  // The ephemeral private key is dropped here — PFS for the pairing channel.
  return { ciphertext: bytesToB64(combined), iv: sealed.iv };
}

// Open a blob sealed by sealKeySync with the recipient's private key.
export async function openKeySync(
  ciphertextB64: string,
  iv: string,
  encPriv: CryptoKey,
): Promise<string> {
  const raw = b64ToBytes(ciphertextB64);
  if (raw.length < 66) throw new Error('key-sync blob too short');
  const ephPubB64 = bytesToB64(raw.slice(0, 65));
  const ctB64 = bytesToB64(raw.slice(65));
  const ephPub = await importPublicKey(ephPubB64);
  const bits = await deriveSharedKeyBits(encPriv, ephPub);
  const key = await importAesKey(bits);
  return e2eeDecrypt(ctB64, iv, key);
}
