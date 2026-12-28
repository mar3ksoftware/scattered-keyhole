// ── Insecure-context crypto fallback ─────────────────────────────────────
// Plain-HTTP origins expose no `crypto.subtle` / `crypto.randomUUID` (both
// are gated on secure contexts). This module provides pure-JS replacements
// built on @noble/*, wire-compatible with native WebCrypto (raw points,
// JWK, HKDF, AES-GCM ct||tag), and installs them on first import. On a
// secure context the install is a no-op.

import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

// ── byte / base64url helpers ─────────────────────────────────────────────

function toBytes(data: BufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function b64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cryptoError(name: string, message: string): DOMException {
  return new DOMException(message, name);
}

// ── key material registry ────────────────────────────────────────────────
// Fallback keys are plain objects (never structured-cloned), so we keep the
// secret/public bytes in a side registry keyed by an opaque handle. This
// mirrors how CryptoKey keeps key material inaccessible to script.

type FallbackKey = {
  readonly kind: 'ecdh' | 'ecdsa' | 'aes';
  readonly extractable: boolean;
  readonly usages: ReadonlyArray<KeyUsage>;
  readonly bytes: Uint8Array; // ECDH/ECDSA: 32-byte scalar (private) or 65-byte point (public); AES: 32-byte key
  readonly publicKey?: Uint8Array; // For private keys: matching 65-byte point
};

const keyRegistry = new WeakMap<object, FallbackKey>();

// ── ECDH ────────────────────────────────────────────────────────────────

function generateEcdhPair(extractable: boolean, usages: Iterable<KeyUsage>): CryptoKeyPair {
  const secretKey = p256.utils.randomSecretKey();
  const publicKey = p256.getPublicKey(secretKey, false);
  const privateHandle: Record<string, unknown> = {};
  const publicHandle: Record<string, unknown> = {};
  keyRegistry.set(privateHandle, {
    kind: 'ecdh',
    extractable,
    usages: Array.from(usages),
    bytes: secretKey,
    publicKey,
  });
  keyRegistry.set(publicHandle, {
    kind: 'ecdh',
    extractable,
    usages: [],
    bytes: publicKey,
  });
  return {
    privateKey: privateHandle as unknown as CryptoKey,
    publicKey: publicHandle as unknown as CryptoKey,
  };
}

function importEcdhRaw(
  raw: Uint8Array,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  if (raw.length !== 65) throw cryptoError('DataError', 'ECDH raw public key must be 65 bytes');
  const point = p256.Point.fromBytes(raw);
  if (point.is0()) throw cryptoError('DataError', 'ECDH public key at infinity');
  if (Array.from(usages).length > 0) {
    throw cryptoError('SyntaxError', 'Unsupported key usage for a ECDH key');
  }
  const handle: Record<string, unknown> = {};
  keyRegistry.set(handle, { kind: 'ecdh', extractable, usages: [], bytes: raw });
  return handle as unknown as CryptoKey;
}

function importEcdhJwk(
  jwk: JsonWebKey,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  const usageList = Array.from(usages);
  if (jwk.kty !== 'EC') throw cryptoError('DataError', 'unsupported kty');
  if (jwk.crv !== 'P-256') throw cryptoError('DataError', 'unsupported crv');
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string')
    throw cryptoError('DataError', 'missing x/y');
  const x = b64urlDecode(jwk.x);
  const y = b64urlDecode(jwk.y);
  if (x.length !== 32 || y.length !== 32) throw cryptoError('DataError', 'bad coordinate length');
  const raw = new Uint8Array(65);
  raw[0] = 0x04;
  raw.set(x, 1);
  raw.set(y, 33);
  // Validate the point is on the curve.
  p256.Point.fromBytes(raw);

  if (typeof jwk.d === 'string') {
    const d = b64urlDecode(jwk.d);
    if (d.length !== 32) throw cryptoError('DataError', 'bad private key length');
    if (!p256.utils.isValidSecretKey(d)) throw cryptoError('DataError', 'invalid private key');
    const handle: Record<string, unknown> = {};
    keyRegistry.set(handle, {
      kind: 'ecdh',
      extractable,
      usages: usageList,
      bytes: d,
      publicKey: raw,
    });
    return handle as unknown as CryptoKey;
  }
  if (usageList.length > 0) {
    throw cryptoError('SyntaxError', 'Unsupported key usage for a ECDH key');
  }
  const handle: Record<string, unknown> = {};
  keyRegistry.set(handle, { kind: 'ecdh', extractable, usages: [], bytes: raw });
  return handle as unknown as CryptoKey;
}

// ── ECDSA P-256 ─────────────────────────────────────────────────────────
// Wire-compatible with native WebCrypto ECDSA: SHA-256 prehash, 64-byte raw
// IEEE P1363 r||s signatures, SEC1 uncompressed points, standard JWK.
// Signing normalizes to low-S; verification accepts both halves so native
// and Dart pointycastle signatures (which do not normalize) verify here.

function generateEcdsaPair(extractable: boolean, usages: Iterable<KeyUsage>): CryptoKeyPair {
  const usageList = Array.from(usages);
  const secretKey = p256.utils.randomSecretKey();
  const publicKey = p256.getPublicKey(secretKey, false);
  const privateHandle: Record<string, unknown> = {};
  const publicHandle: Record<string, unknown> = {};
  keyRegistry.set(privateHandle, {
    kind: 'ecdsa',
    extractable,
    usages: usageList.filter((u) => u === 'sign'),
    bytes: secretKey,
    publicKey,
  });
  keyRegistry.set(publicHandle, {
    kind: 'ecdsa',
    extractable,
    usages: usageList.filter((u) => u === 'verify'),
    bytes: publicKey,
  });
  return {
    privateKey: privateHandle as unknown as CryptoKey,
    publicKey: publicHandle as unknown as CryptoKey,
  };
}

function importEcdsaRaw(
  raw: Uint8Array,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  if (raw.length !== 65) throw cryptoError('DataError', 'ECDSA raw public key must be 65 bytes');
  const usageList = Array.from(usages);
  if (usageList.some((u) => u !== 'verify')) {
    throw cryptoError('SyntaxError', 'Unsupported key usage for an ECDSA key');
  }
  const point = p256.Point.fromBytes(raw);
  if (point.is0()) throw cryptoError('DataError', 'ECDSA public key at infinity');
  const handle: Record<string, unknown> = {};
  keyRegistry.set(handle, { kind: 'ecdsa', extractable, usages: usageList, bytes: raw });
  return handle as unknown as CryptoKey;
}

function importEcdsaJwk(
  jwk: JsonWebKey,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  const usageList = Array.from(usages);
  if (jwk.kty !== 'EC') throw cryptoError('DataError', 'unsupported kty');
  if (jwk.crv !== 'P-256') throw cryptoError('DataError', 'unsupported crv');
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string')
    throw cryptoError('DataError', 'missing x/y');
  const x = b64urlDecode(jwk.x);
  const y = b64urlDecode(jwk.y);
  if (x.length !== 32 || y.length !== 32) throw cryptoError('DataError', 'bad coordinate length');
  const raw = new Uint8Array(65);
  raw[0] = 0x04;
  raw.set(x, 1);
  raw.set(y, 33);
  p256.Point.fromBytes(raw); // validate the point is on the curve

  if (typeof jwk.d === 'string') {
    if (usageList.some((u) => u !== 'sign')) {
      throw cryptoError('SyntaxError', 'Unsupported key usage for an ECDSA key');
    }
    const d = b64urlDecode(jwk.d);
    if (d.length !== 32) throw cryptoError('DataError', 'bad private key length');
    if (!p256.utils.isValidSecretKey(d)) throw cryptoError('DataError', 'invalid private key');
    const handle: Record<string, unknown> = {};
    keyRegistry.set(handle, {
      kind: 'ecdsa',
      extractable,
      usages: usageList,
      bytes: d,
      publicKey: raw,
    });
    return handle as unknown as CryptoKey;
  }
  if (usageList.some((u) => u !== 'verify')) {
    throw cryptoError('SyntaxError', 'Unsupported key usage for an ECDSA key');
  }
  const handle: Record<string, unknown> = {};
  keyRegistry.set(handle, { kind: 'ecdsa', extractable, usages: usageList, bytes: raw });
  return handle as unknown as CryptoKey;
}

// WebCrypto ECDSA signs/verifies only over a prehash the caller names; the
// fallback curve hashes with SHA-256, so anything else is unsupported.
function requireSha256(algorithm: EcdsaParams): void {
  const hash = typeof algorithm.hash === 'string' ? algorithm.hash : algorithm.hash?.name;
  if (hash !== 'SHA-256')
    throw cryptoError('NotSupportedError', `unsupported hash ${String(hash)}`);
}

async function deriveEcdhBits(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  length: number,
): Promise<ArrayBuffer> {
  const priv = keyRegistry.get(privateKey as object);
  const pub = keyRegistry.get(publicKey as object);
  if (priv?.kind !== 'ecdh') throw cryptoError('InvalidAccessError', 'not an ECDH private key');
  if (pub?.kind !== 'ecdh') throw cryptoError('InvalidAccessError', 'not an ECDH public key');
  if (priv.bytes.length !== 32) throw cryptoError('InvalidAccessError', 'not a private key');
  const shared = p256.getSharedSecret(priv.bytes, pub.bytes, false); // 65-byte uncompressed
  const x = shared.slice(1, 33); // ECDH shared secret = x-coordinate
  if (length === -1 || length === undefined) return toArrayBuffer(x);
  if (length % 8 !== 0) throw cryptoError('OperationError', 'length must be multiple of 8');
  const byteLength = length / 8;
  if (byteLength > x.length) throw cryptoError('OperationError', 'length too large');
  return toArrayBuffer(x.slice(0, byteLength));
}

// ── AES-GCM ─────────────────────────────────────────────────────────────

function importAesKey(
  raw: Uint8Array,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  if (raw.length !== 32) throw cryptoError('DataError', 'AES-256 key must be 32 bytes');
  const handle: Record<string, unknown> = {};
  keyRegistry.set(handle, { kind: 'aes', extractable, usages: Array.from(usages), bytes: raw });
  return handle as unknown as CryptoKey;
}

function importAesJwk(
  jwk: JsonWebKey,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  if (jwk.kty !== 'oct') throw cryptoError('DataError', 'unsupported kty');
  if (typeof jwk.k !== 'string') throw cryptoError('DataError', 'missing k');
  return importAesKey(b64urlDecode(jwk.k), extractable, usages);
}

async function aesGcmEncrypt(
  algorithm: AesGcmParams,
  key: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const material = keyRegistry.get(key as object);
  if (material?.kind !== 'aes') throw cryptoError('InvalidAccessError', 'not an AES key');
  const iv = toBytes(algorithm.iv);
  const aad = algorithm.additionalData ? toBytes(algorithm.additionalData) : undefined;
  const ciphertext = gcm(material.bytes, iv, aad).encrypt(toBytes(data));
  return toArrayBuffer(ciphertext);
}

async function aesGcmDecrypt(
  algorithm: AesGcmParams,
  key: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const material = keyRegistry.get(key as object);
  if (material?.kind !== 'aes') throw cryptoError('InvalidAccessError', 'not an AES key');
  const iv = toBytes(algorithm.iv);
  const aad = algorithm.additionalData ? toBytes(algorithm.additionalData) : undefined;
  try {
    return toArrayBuffer(gcm(material.bytes, iv, aad).decrypt(toBytes(data)));
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes('invalid tag')) {
      throw cryptoError('OperationError', 'The operation failed for an operation-specific reason');
    }
    throw cause;
  }
}

// ── HKDF / digest ───────────────────────────────────────────────────────

async function hkdfBits(
  algorithm: HkdfParams,
  baseKey: CryptoKey,
  length: number,
): Promise<ArrayBuffer> {
  const material = keyRegistry.get(baseKey as object);
  if (!material) throw cryptoError('InvalidAccessError', 'unknown key');
  if (length % 8 !== 0) throw cryptoError('OperationError', 'length must be multiple of 8');
  const byteLength = length / 8;
  const ikm = material.bytes;
  const salt = algorithm.salt ? toBytes(algorithm.salt) : new Uint8Array(0);
  const info = algorithm.info ? toBytes(algorithm.info) : new Uint8Array(0);
  const derived = hkdf(sha256, ikm, salt, info, byteLength);
  return toArrayBuffer(derived);
}

async function digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
  const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
  if (name !== 'SHA-256') throw cryptoError('NotSupportedError', `unsupported hash ${name}`);
  return toArrayBuffer(sha256(toBytes(data)));
}

// ── exportKey / importKey dispatch ──────────────────────────────────────

async function exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
  const material = keyRegistry.get(key as object);
  if (!material) throw cryptoError('InvalidAccessError', 'unknown key');
  if (!material.extractable) throw cryptoError('InvalidAccessError', 'key not extractable');

  if (material.kind === 'ecdh' || material.kind === 'ecdsa') {
    if (material.bytes.length === 32) {
      // Private scalar.
      if (format === 'raw') throw cryptoError('OperationError', 'cannot export private key as raw');
      const jwk: JsonWebKey = {
        kty: 'EC',
        crv: 'P-256',
        x: b64urlEncode(material.publicKey?.slice(1, 33) ?? new Uint8Array(0)),
        y: b64urlEncode(material.publicKey?.slice(33, 65) ?? new Uint8Array(0)),
        d: b64urlEncode(material.bytes),
        ext: true,
        key_ops: Array.from(material.usages),
      };
      return jwk;
    }
    // Public point (65 bytes uncompressed).
    if (format === 'raw') return toArrayBuffer(material.bytes);
    const x = material.bytes.slice(1, 33);
    const y = material.bytes.slice(33, 65);
    const jwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: b64urlEncode(x),
      y: b64urlEncode(y),
      ext: true,
      key_ops: Array.from(material.usages),
    };
    return jwk;
  }

  // AES key.
  if (format === 'raw') return toArrayBuffer(material.bytes);
  const jwk: JsonWebKey = {
    kty: 'oct',
    k: b64urlEncode(material.bytes),
    ext: true,
    key_ops: Array.from(material.usages),
  };
  return jwk;
}

function importKey(
  format: KeyFormat,
  keyData: JsonWebKey | ArrayBuffer | ArrayBufferView,
  algorithm:
    | AlgorithmIdentifier
    | RsaHashedImportParams
    | EcKeyImportParams
    | HmacImportParams
    | AesKeyAlgorithm
    | HkdfParams
    | Pbkdf2Params,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKey {
  const name = typeof algorithm === 'string' ? algorithm : algorithm.name;

  if (name === 'ECDH') {
    if (format === 'raw') {
      return importEcdhRaw(toBytes(keyData as BufferSource), extractable, usages);
    }
    if (format === 'jwk') {
      return importEcdhJwk(keyData as JsonWebKey, extractable, usages);
    }
    throw cryptoError('NotSupportedError', 'unsupported format');
  }

  if (name === 'ECDSA') {
    if (format === 'raw') {
      return importEcdsaRaw(toBytes(keyData as BufferSource), extractable, usages);
    }
    if (format === 'jwk') {
      return importEcdsaJwk(keyData as JsonWebKey, extractable, usages);
    }
    throw cryptoError('NotSupportedError', 'unsupported format');
  }

  if (name === 'AES-GCM' || name === 'AES-CBC' || name === 'AES-CTR' || name === 'AES-KW') {
    if (format === 'raw') {
      return importAesKey(toBytes(keyData as BufferSource), extractable, usages);
    }
    if (format === 'jwk') {
      return importAesJwk(keyData as JsonWebKey, extractable, usages);
    }
    throw cryptoError('NotSupportedError', 'unsupported format');
  }

  if (name === 'HKDF') {
    // HKDF base keys are imported as raw bits; we store them like AES material.
    if (format !== 'raw') throw cryptoError('NotSupportedError', 'unsupported format');
    const raw = toBytes(keyData as BufferSource);
    const handle: Record<string, unknown> = {};
    keyRegistry.set(handle, { kind: 'aes', extractable, usages: Array.from(usages), bytes: raw });
    return handle as unknown as CryptoKey;
  }

  throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
}

// ── fallback subtle surface ──────────────────────────────────────────────

function generateKey(
  algorithm: AlgorithmIdentifier | RsaHashedKeyGenParams | EcKeyGenParams | AesKeyGenParams,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): CryptoKeyPair | CryptoKey {
  const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
  if (name === 'ECDH') {
    const params = typeof algorithm === 'object' ? algorithm : null;
    if (params && 'namedCurve' in params && params.namedCurve !== 'P-256') {
      throw cryptoError('NotSupportedError', `unsupported curve ${String(params.namedCurve)}`);
    }
    return generateEcdhPair(extractable, usages);
  }
  if (name === 'ECDSA') {
    const params = typeof algorithm === 'object' ? algorithm : null;
    if (params && 'namedCurve' in params && params.namedCurve !== 'P-256') {
      throw cryptoError('NotSupportedError', `unsupported curve ${String(params.namedCurve)}`);
    }
    return generateEcdsaPair(extractable, usages);
  }
  if (name === 'AES-GCM' || name === 'AES-CBC' || name === 'AES-CTR') {
    const params = typeof algorithm === 'object' ? algorithm : null;
    const length = params && 'length' in params ? params.length : 256;
    if (length !== 256) throw cryptoError('NotSupportedError', 'only AES-256 supported');
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return importAesKey(bytes, extractable, usages);
  }
  throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
}

async function deriveKey(
  algorithm: AlgorithmIdentifier | EcdhKeyDeriveParams | HkdfParams | Pbkdf2Params,
  baseKey: CryptoKey,
  length: number,
  extractable: boolean,
  usages: Iterable<KeyUsage>,
): Promise<CryptoKey> {
  const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
  if (name === 'HKDF') {
    const bits = await hkdfBits(algorithm as HkdfParams, baseKey, length);
    return importAesKey(new Uint8Array(bits), extractable, usages);
  }
  if (name === 'ECDH') {
    const params = algorithm as EcdhKeyDeriveParams;
    const bits = await deriveEcdhBits(baseKey, params.public, length);
    return importAesKey(new Uint8Array(bits), extractable, usages);
  }
  throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
}

function checkUsages(material: FallbackKey, needed: readonly KeyUsage[]): void {
  for (const usage of needed) {
    if (!material.usages.includes(usage)) {
      throw cryptoError('InvalidAccessError', `key does not allow ${usage}`);
    }
  }
}

const fallbackSubtle: SubtleCrypto = {
  async encrypt(algorithm, key, data) {
    const material = keyRegistry.get(key as object);
    if (!material) throw cryptoError('InvalidAccessError', 'unknown key');
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name === 'AES-GCM') {
      checkUsages(material, ['encrypt']);
      return aesGcmEncrypt(algorithm as AesGcmParams, key, data);
    }
    throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
  },
  async decrypt(algorithm, key, data) {
    const material = keyRegistry.get(key as object);
    if (!material) throw cryptoError('InvalidAccessError', 'unknown key');
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name === 'AES-GCM') {
      checkUsages(material, ['decrypt']);
      return aesGcmDecrypt(algorithm as AesGcmParams, key, data);
    }
    throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
  },
  async sign(algorithm, key, data) {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name !== 'ECDSA') throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
    requireSha256(algorithm as EcdsaParams);
    const material = keyRegistry.get(key as object);
    if (material?.kind !== 'ecdsa') throw cryptoError('InvalidAccessError', 'not an ECDSA key');
    checkUsages(material, ['sign']);
    if (material.bytes.length !== 32) throw cryptoError('InvalidAccessError', 'not a private key');
    // SHA-256 prehash + compact r||s matches WebCrypto byte-for-byte.
    return toArrayBuffer(p256.sign(toBytes(data), material.bytes, { prehash: true }));
  },
  async verify(algorithm, key, signature, data) {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name !== 'ECDSA') throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
    requireSha256(algorithm as EcdsaParams);
    const material = keyRegistry.get(key as object);
    if (material?.kind !== 'ecdsa') throw cryptoError('InvalidAccessError', 'not an ECDSA key');
    checkUsages(material, ['verify']);
    if (material.bytes.length !== 65) throw cryptoError('InvalidAccessError', 'not a public key');
    try {
      // lowS:false — accept high-S signatures from native/Dart signers that
      // do not normalize; our own signatures are low-S.
      return p256.verify(toBytes(signature), toBytes(data), material.bytes, {
        prehash: true,
        lowS: false,
      });
    } catch {
      return false;
    }
  },
  async deriveBits(algorithm, baseKey, length) {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    const material = keyRegistry.get(baseKey as object);
    if (!material) throw cryptoError('InvalidAccessError', 'unknown key');
    if (name === 'ECDH') {
      checkUsages(material, ['deriveBits']);
      // null/undefined length = entire shared secret (WebCrypto semantics).
      return deriveEcdhBits(baseKey, (algorithm as EcdhKeyDeriveParams).public, length ?? -1);
    }
    if (name === 'HKDF') {
      checkUsages(material, ['deriveBits']);
      if (length === null || length === undefined) {
        throw cryptoError('OperationError', 'length cannot be null');
      }
      return hkdfBits(algorithm as HkdfParams, baseKey, length);
    }
    throw cryptoError('NotSupportedError', `unsupported algorithm ${name}`);
  },
  async deriveKey(algorithm, baseKey, derivedKeyType, extractable, keyUsages) {
    // WebCrypto takes the derived key length from derivedKeyType, not a bit
    // count argument; default to AES-256 (32 bytes) when not specified.
    const bitLength =
      typeof derivedKeyType === 'object' &&
      'length' in derivedKeyType &&
      typeof derivedKeyType.length === 'number'
        ? derivedKeyType.length
        : 256;
    return deriveKey(algorithm, baseKey, bitLength, extractable, keyUsages);
  },
  async generateKey(algorithm, extractable, usages) {
    return generateKey(algorithm, extractable, usages);
  },
  async importKey(format, keyData, algorithm, extractable, usages) {
    return importKey(format, keyData, algorithm, extractable, usages);
  },
  async exportKey(format, key) {
    return exportKey(format, key);
  },
  async wrapKey() {
    throw cryptoError('NotSupportedError', 'wrapKey not supported');
  },
  async unwrapKey() {
    throw cryptoError('NotSupportedError', 'unwrapKey not supported');
  },
  async digest(algorithm, data) {
    return digest(algorithm, data);
  },
} as SubtleCrypto;

// ── randomUUID (RFC 4122 v4) ─────────────────────────────────────────────

function fallbackRandomUUID(): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const view = new DataView(bytes.buffer);
  view.setUint8(6, (view.getUint8(6) & 0x0f) | 0x40); // version 4
  view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80); // variant 10
  const b = Array.from(bytes, (value) => value.toString(16).padStart(2, '0'));
  const h = (start: number, count: number): string => b.slice(start, start + count).join('');
  return `${h(0, 4)}-${h(4, 2)}-${h(6, 2)}-${h(8, 2)}-${h(10, 6)}`;
}

// ── install ──────────────────────────────────────────────────────────────

function memberUsable(target: Crypto, name: 'subtle' | 'randomUUID'): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (name === 'randomUUID') {
    return typeof target.randomUUID === 'function';
  }
  // subtle: usable if present as a value (not a throwing getter).
  if (!descriptor) return typeof target.subtle === 'object' && target.subtle !== null;
  if (descriptor.get) {
    try {
      return typeof target.subtle === 'object' && target.subtle !== null;
    } catch {
      return false;
    }
  }
  return typeof descriptor.value === 'object' && descriptor.value !== null;
}

function defineMember(target: Crypto, name: 'subtle' | 'randomUUID', value: unknown): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  // Non-configurable members cannot be replaced (native present on Node).
  if (descriptor && descriptor.configurable === false) return false;
  try {
    Object.defineProperty(target, name, {
      value,
      configurable: true,
      writable: true,
      enumerable: false,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Install the fallback `crypto.subtle` / `crypto.randomUUID` on `target`
 * (defaults to the global `crypto`) when they are missing or broken.
 * Never clobbers working native implementations. Returns true if anything
 * was installed.
 */
export function installInsecureCrypto(target: Crypto = globalThis.crypto): boolean {
  let installed = false;
  if (!memberUsable(target, 'subtle')) {
    if (defineMember(target, 'subtle', fallbackSubtle)) installed = true;
  }
  if (!memberUsable(target, 'randomUUID')) {
    if (defineMember(target, 'randomUUID', fallbackRandomUUID)) installed = true;
  }
  return installed;
}

// Install on first import (side effect) so every entry point is covered.
installInsecureCrypto();

export { fallbackRandomUUID, fallbackSubtle };
