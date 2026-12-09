// ── E2EE avatars (item 10.1) ──────────────────────────────────────────
//
// The avatar key + fileId travel inside the existing encrypted DM/group
// message path as a new envelope type `avatar`. The server never parses
// envelopes, so it learns only "this uuid holds a ciphertext blob".
// Recipients divert these envelopes out of the message flow (never
// rendered, never unread, never notified) and persist a local mapping
// `username -> {f,k,i,s,ts}` (last-wins by ts, bounded ~100 entries).

import type { AvatarEntry } from '../types';
import { CONSTANTS } from '../types';
import { apiBase, base64ToBytes, bytesToBase64, MediaError, stripImageMetadata } from './media';

export type { AvatarEntry };

export type EncryptedAvatar = {
  readonly key: string;
  readonly iv: string;
  readonly sha256: string;
  readonly ciphertext: Uint8Array<ArrayBuffer>;
};

const STORAGE_KEY = 'sk.avatars';
const MAX_ENTRIES = 100;
const AVATAR_MIME_ALLOWLIST: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
const AVATAR_SIZE = 256;
const AVATAR_JPEG_QUALITY = 0.9;

// ── Store (entries + decrypted-URL cache, subscribable for React) ──────

const entries = new Map<string, AvatarEntry>();
const urls = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

function bump(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function isEntry(value: unknown): value is AvatarEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['f'] === 'string' &&
    typeof record['k'] === 'string' &&
    typeof record['i'] === 'string' &&
    typeof record['s'] === 'string' &&
    typeof record['ts'] === 'number' &&
    Number.isFinite(record['ts'])
  );
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or unavailable — the in-memory map still works.
  }
}

function loadFromStorage(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    for (const [username, value] of Object.entries(parsed)) {
      if (isEntry(value)) entries.set(username, value);
    }
  } catch {
    // Corrupt or unavailable storage — start empty.
  }
}

loadFromStorage();

// Cross-tab sync: another tab changed the mapping.
try {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    entries.clear();
    loadFromStorage();
    bump();
  });
} catch {
  // No window (SSR tests) — in-memory only.
}

export function subscribeAvatars(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function avatarVersion(): number {
  return version;
}

export function getAvatar(username: string): AvatarEntry | undefined {
  return entries.get(username);
}

export function getFileUrl(fileId: string): string | undefined {
  return urls.get(fileId);
}

// Last-wins by ts: an older announcement never clobbers a newer one.
// Returns true when the store now holds this entry (or the clear).
export function putAvatar(username: string, entry: AvatarEntry): boolean {
  if (username.length === 0) return false;
  const current = entries.get(username);
  if (current !== undefined && current.ts > entry.ts) return false;
  if (entry.f === '') {
    // Clear announcement (f: '') drops the mapping unless a newer one won.
    if (current !== undefined) entries.delete(username);
    persist();
    bump();
    return true;
  }
  entries.set(username, entry);
  // Bound the map: evict the oldest ts first (the just-set entry has the
  // newest ts, so it survives).
  if (entries.size > MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [key, value] of entries) {
      if (value.ts < oldestTs) {
        oldestTs = value.ts;
        oldestKey = key;
      }
    }
    if (oldestKey !== null) entries.delete(oldestKey);
  }
  persist();
  bump();
  return true;
}

export function removeAvatar(username: string): void {
  if (!entries.delete(username)) return;
  persist();
  bump();
}

// Logout: drop the whole mapping and revoke decrypted image URLs.
export function clearAvatarStore(): void {
  entries.clear();
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  inflight.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  bump();
}

// ── Envelope (wire: { t: 'avatar', b: { f, k, i, s, ts } }) ────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseB64Field(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const bytes = base64ToBytes(value);
  return bytes !== null && bytes.length > 0 ? value : null;
}

export function wrapAvatarEnvelope(entry: AvatarEntry): string {
  if (entry.f === '') return JSON.stringify({ t: 'avatar', b: { f: '', ts: entry.ts } });
  return JSON.stringify({ t: 'avatar', b: entry });
}

// Strict parse: a malformed avatar envelope is dropped (returns null),
// never rendered as raw text — drop-never-reject for the message flow,
// but the mapping only ever holds validated fields.
export function parseAvatarEnvelope(plaintext: string): AvatarEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed['t'] !== 'avatar') return null;
  const body = parsed['b'];
  if (!isRecord(body)) return null;
  const f = body['f'];
  const ts = body['ts'];
  if (typeof f !== 'string' || typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    return null;
  }
  if (f === '') return { f: '', k: '', i: '', s: '', ts };
  const k = parseB64Field(body['k']);
  const i = parseB64Field(body['i']);
  const s = parseB64Field(body['s']);
  if (k === null || i === null || s === null) return null;
  return { f, k, i, s, ts };
}

// Divert entry point for every receive path (live DM, live group, group
// history replay, late-key retry). Returns true when the plaintext was an
// avatar envelope: the caller must NOT append, count or notify.
export function ingestAvatarEnvelope(plaintext: string, sender: string): boolean {
  const entry = parseAvatarEnvelope(plaintext);
  if (entry === null) return false;
  if (sender.length === 0) return true;
  putAvatar(sender, entry);
  return true;
}

// ── Client pipeline: decode → center-crop → 256px → re-encode → AES ───

function createAvatarCanvas(): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(AVATAR_SIZE, AVATAR_SIZE);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    return canvas;
  }
  throw new MediaError('Could not process that file.');
}

function encodeAvatarCanvas(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob({ type: 'image/jpeg', quality: AVATAR_JPEG_QUALITY });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob === null) reject(new MediaError('Could not process that file.'));
        else resolve(blob);
      },
      'image/jpeg',
      AVATAR_JPEG_QUALITY,
    );
  });
}

// Fail closed: unsupported format or decode failure throws a friendly
// MediaError and nothing is uploaded. Re-encoding through a canvas
// structurally drops ALL metadata (EXIF/XMP/IPTC) — this IS the scrub;
// the output is fresh encoder bytes, never passthrough input bytes.
export async function prepareAvatar(file: File): Promise<Uint8Array<ArrayBuffer>> {
  if (file.size <= 0) throw new MediaError('Could not process that file.');
  // The 128 KiB cap applies to the ENCODED blob (256px output), not the
  // picked file: phone photos are megabytes before the resize.
  if (file.size > CONSTANTS.MAX_MEDIA_BYTES) {
    throw new MediaError('File is too large (16 MB max).');
  }
  if (!AVATAR_MIME_ALLOWLIST.includes(file.type)) {
    throw new MediaError('Please choose a JPG, PNG or WebP image.');
  }
  if (typeof createImageBitmap !== 'function') {
    // No image decoder (fail closed — also the node test environment).
    throw new MediaError('Could not process that file.');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new MediaError('Could not read that image. Please choose a JPG or PNG.');
  }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (!Number.isFinite(side) || side <= 0) throw new MediaError('Could not process that file.');
    const sx = (bitmap.width - side) / 2;
    const sy = (bitmap.height - side) / 2;
    const canvas = createAvatarCanvas();
    const ctx = canvas.getContext('2d') as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (ctx === null) throw new MediaError('Could not process that file.');
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
    const blob = await encodeAvatarCanvas(canvas);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0 || bytes.length > CONSTANTS.MAX_AVATAR_BYTES) {
      throw new MediaError('Could not process that file.');
    }
    // Defense in depth: the encoder output is already metadata-free, but
    // never let a passthrough byte sequence slip through.
    return stripImageMetadata(bytes, 'image/jpeg');
  } finally {
    bitmap.close();
  }
}

export async function encryptAvatar(bytes: Uint8Array<ArrayBuffer>): Promise<EncryptedAvatar> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, [
    'encrypt',
  ]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, bytes),
  );
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
  return {
    key: bytesToBase64(key),
    iv: bytesToBase64(iv),
    sha256: bytesToBase64(digest),
    ciphertext,
  };
}

export async function uploadAvatar(
  fileId: string,
  ciphertext: Uint8Array<ArrayBuffer>,
  token: string,
): Promise<void> {
  if (token.length === 0) throw new MediaError('Not connected. Please try again.');
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/avatar/${fileId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: ciphertext,
    });
  } catch {
    throw new MediaError('Upload failed. Please try again.');
  }
  if (!response.ok) throw new MediaError('Upload failed. Please try again.');
}

// ── Fetch + decrypt (server bytes are ciphertext; verify, then open) ───

export async function decryptAvatar(
  entry: AvatarEntry,
  ciphertext: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const expected = base64ToBytes(entry.s);
    if (expected === null) return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
    if (digest.length !== expected.length) return null;
    for (let index = 0; index < digest.length; index++) {
      if (digest[index] !== expected[index]) return null;
    }
    const keyBytes = base64ToBytes(entry.k);
    const ivBytes = base64ToBytes(entry.i);
    if (keyBytes === null || ivBytes === null) return null;
    const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'decrypt',
    ]);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes },
      cryptoKey,
      ciphertext,
    );
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

// Returns an object URL for the decrypted image, or null when the blob is
// gone (30-day TTL), the token is missing, or decryption fails — callers
// fall back to the letter placeholder.
export async function fetchAvatarUrl(entry: AvatarEntry, token: string): Promise<string | null> {
  if (entry.f === '' || token.length === 0) return null;
  const cached = urls.get(entry.f);
  if (cached !== undefined) return cached;
  const pending = inflight.get(entry.f);
  if (pending !== undefined) return pending;

  const run = (async (): Promise<string | null> => {
    let ciphertext: Uint8Array<ArrayBuffer>;
    try {
      const response = await fetch(`${apiBase()}/avatar/${entry.f}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) return null;
      ciphertext = new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
    const plain = await decryptAvatar(entry, ciphertext);
    if (plain === null) return null;
    const url = URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' }));
    urls.set(entry.f, url);
    bump();
    return url;
  })();

  inflight.set(entry.f, run);
  try {
    return await run;
  } finally {
    inflight.delete(entry.f);
  }
}
