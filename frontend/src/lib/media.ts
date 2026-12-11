// ── Media sharing: envelope parsing, metadata stripping, upload/fetch ──
// Self-contained on purpose — the E2EE module stays untouched.
import './insecure-crypto'; // installs crypto.subtle/randomUUID fallback on HTTP

import type { MediaDescriptor } from '../types';
import { CONSTANTS } from '../types';
import { remuxMp4 } from './scrub-mp4';
import { stripWebmMetadata } from './scrub-webm';

export class MediaError extends Error {}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const MEDIA_MIME_ALLOWLIST: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mp4',
  'audio/webm',
  'audio/mpeg',
];

// Item 11.1: documents/files ride the same opaque-blob pipeline with a
// higher cap. The server never parses types — this list is the client gate.
export const FILE_MIME_ALLOWLIST: readonly string[] = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/zip',
];

export function isFileMime(mime: string): boolean {
  return FILE_MIME_ALLOWLIST.includes(mime);
}

// File-input accept list: every allowlisted MIME plus the office/ODF
// extensions (browsers report those inconsistently).
export const PICKER_ACCEPT: string = [
  ...MEDIA_MIME_ALLOWLIST,
  ...FILE_MIME_ALLOWLIST,
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.md',
].join(',');

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// Trigger a browser save for an object URL (explicit download only —
// privacy mode blocks this at every call site).
export function saveBlobUrl(url: string, name: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

// ── Sequential download/save manager (item 11.3) ───────────────────────
//
// One network/disk operation at a time: saving a whole album never
// stampedes the server rate limit or the browser, and each task still
// surfaces its own failure to the caller.

let downloadChain: Promise<unknown> = Promise.resolve();

export function enqueueDownload<T>(task: () => Promise<T>): Promise<T> {
  const run = downloadChain.then(task, task);
  downloadChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mp4': 'm4a',
  'audio/webm': 'weba',
  'audio/mpeg': 'mp3',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/zip': 'zip',
};

export function saveFileName(descriptor: MediaDescriptor): string {
  const given = descriptor.name?.trim();
  if (given !== undefined && given.length > 0) return given;
  const ext = MIME_EXTENSIONS[descriptor.mime] ?? 'bin';
  return `${descriptor.fileId}.${ext}`;
}

export type SaveOutcome = 'saved' | 'blocked' | 'failed';

// Explicit save to disk. Privacy-only mode blocks it before any network
// work happens; otherwise the bytes come from cache or a fresh decrypt.
export async function saveMediaDescriptor(
  descriptor: MediaDescriptor,
  token: string | null,
  privacyOnly: boolean,
): Promise<SaveOutcome> {
  if (privacyOnly) return 'blocked';
  try {
    const cached = getCached(descriptor.fileId);
    let url: string;
    if (cached !== undefined && cached.status === 'ready') {
      url = cached.blobUrl;
    } else {
      const result = await downloadAndDecrypt(descriptor, token);
      if (result.status !== 'ready') return 'failed';
      url = URL.createObjectURL(new Blob([result.bytes], { type: descriptor.mime }));
      putCached(descriptor.fileId, { status: 'ready', blobUrl: url });
    }
    saveBlobUrl(url, saveFileName(descriptor));
    return 'saved';
  } catch {
    return 'failed';
  }
}

const EXTENSION_MIME: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  zip: 'application/zip',
};

export function mimeForFileName(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return null;
  return EXTENSION_MIME[name.slice(dot + 1).toLowerCase()] ?? null;
}

// ── Base64 helpers (duplicated locally; e2ee.ts stays untouched) ────────

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

// ── Envelope reception (A.2 rule, order-agnostic) ───────────────────────

// Validate the descriptor fields shared by the primary attachment and
// every album entry. `size` is capped by category: files up to
// MAX_FILE_BYTES, rich media up to MAX_MEDIA_BYTES.
function parseDescriptorFields(fields: Record<string, unknown>): MediaDescriptor | null {
  const fileId = fields['fileId'];
  if (typeof fileId !== 'string' || !UUID_V4_RE.test(fileId)) return null;

  const key = fields['key'];
  if (typeof key !== 'string') return null;
  const keyBytes = base64ToBytes(key);
  if (keyBytes === null || keyBytes.length !== 32) return null;

  const iv = fields['iv'];
  if (typeof iv !== 'string') return null;
  const ivBytes = base64ToBytes(iv);
  if (ivBytes === null || ivBytes.length !== 12) return null;

  const sha256 = fields['sha256'];
  if (typeof sha256 !== 'string') return null;
  const shaBytes = base64ToBytes(sha256);
  if (shaBytes === null || shaBytes.length !== 32) return null;

  const mime = fields['mime'];
  if (typeof mime !== 'string' || mime.length === 0) return null;

  const sizeCap = isFileMime(mime) ? CONSTANTS.MAX_FILE_BYTES : CONSTANTS.MAX_MEDIA_BYTES;
  const size = fields['size'];
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > sizeCap) {
    return null;
  }

  const rawW = fields['w'];
  const rawH = fields['h'];
  let width: number | undefined;
  let height: number | undefined;
  if (rawW !== undefined || rawH !== undefined) {
    if (typeof rawW !== 'number' || !Number.isInteger(rawW) || rawW <= 0) return null;
    if (typeof rawH !== 'number' || !Number.isInteger(rawH) || rawH <= 0) return null;
    width = rawW;
    height = rawH;
  }

  const rawName = fields['name'];
  if (rawName !== undefined && typeof rawName !== 'string') return null;

  // Voice duration: a bad value drops the field instead of rejecting the
  // whole message (B2) — the bubble just shows no duration.
  const rawDuration = fields['d'];
  const duration =
    typeof rawDuration === 'number' && rawDuration > 0 && rawDuration <= 300
      ? rawDuration
      : undefined;

  // Chunked upload (item 11.1): `n`/`cs` are a matched pair. Present-but-
  // malformed values reject the envelope (the ciphertext cannot be
  // decrypted without them); n <= 1 is normalized away as single-shot.
  const rawN = fields['n'];
  const rawCs = fields['cs'];
  let chunkCount: number | undefined;
  let chunkSize: number | undefined;
  if (rawN !== undefined) {
    if (rawN === 1 && (rawCs === undefined || rawCs === 1)) {
      // Single chunk — equivalent to an absent pair.
    } else if (
      typeof rawN === 'number' &&
      Number.isInteger(rawN) &&
      rawN > 1 &&
      rawN <= 512 &&
      typeof rawCs === 'number' &&
      Number.isInteger(rawCs) &&
      rawCs > 0 &&
      rawCs <= 8 * 1024 * 1024 &&
      size - (rawN - 1) * rawCs > 0 &&
      size - (rawN - 1) * rawCs <= rawCs
    ) {
      chunkCount = rawN;
      chunkSize = rawCs;
    } else {
      return null;
    }
  } else if (rawCs !== undefined) {
    return null;
  }

  const base = {
    t: 'media' as const,
    v: 1 as const,
    fileId,
    key,
    iv,
    sha256,
    mime,
    size,
    ...(duration !== undefined ? { d: duration } : {}),
    ...(chunkCount !== undefined && chunkSize !== undefined
      ? { n: chunkCount, cs: chunkSize }
      : {}),
  };
  if (width !== undefined && height !== undefined) {
    if (typeof rawName === 'string') return { ...base, w: width, h: height, name: rawName };
    return { ...base, w: width, h: height };
  }
  if (typeof rawName === 'string') return { ...base, name: rawName };
  return base;
}

export type MediaMessage = {
  readonly descriptor: MediaDescriptor;
  readonly cap?: string;
  readonly al?: readonly MediaDescriptor[];
};

// Full media envelope: primary descriptor plus the optional item-11.1
// caption (`cap`) and album extras (`al`). A bad caption or album drops
// that key only (B2 drop-never-reject); a bad primary rejects the message.
export function parseMediaMessage(plaintext: string): MediaMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const fields = parsed as Record<string, unknown>;
  if (fields['t'] !== 'media' || fields['v'] !== 1) return null;

  const descriptor = parseDescriptorFields(fields);
  if (descriptor === null) return null;

  const rawCap = fields['cap'];
  const cap =
    typeof rawCap === 'string' && rawCap.length <= CONSTANTS.MAX_CAPTION_LENGTH
      ? rawCap
      : undefined;

  const rawAl = fields['al'];
  let al: readonly MediaDescriptor[] | undefined;
  if (Array.isArray(rawAl) && rawAl.length > 0 && rawAl.length < CONSTANTS.MAX_ALBUM_ATTACHMENTS) {
    const items: MediaDescriptor[] = [];
    let valid = true;
    for (const item of rawAl) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        valid = false;
        break;
      }
      const parsedItem = parseDescriptorFields(item as Record<string, unknown>);
      if (parsedItem === null) {
        valid = false;
        break;
      }
      items.push(parsedItem);
    }
    if (valid) al = items;
  }

  return {
    descriptor,
    ...(cap !== undefined ? { cap } : {}),
    ...(al !== undefined ? { al } : {}),
  };
}

export function parseMediaEnvelope(plaintext: string): MediaDescriptor | null {
  return parseMediaMessage(plaintext)?.descriptor ?? null;
}

// ── Metadata stripping (fail closed) ────────────────────────────────────

export function stripImageMetadata(
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
): Uint8Array<ArrayBuffer> {
  if (!mime.startsWith('image/')) return bytes;
  try {
    if (mime === 'image/jpeg') return stripJpeg(bytes);
    if (mime === 'image/png') return stripPng(bytes);
    if (mime === 'image/webp') return stripWebp(bytes);
    // GIFs carry no EXIF/metadata chunks worth stripping; pass through.
    if (mime === 'image/gif') return bytes;
    throw new Error('unsupported image type');
  } catch {
    throw new MediaError('Could not process that file.');
  }
}

function stripJpeg(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('missing SOI');
  }
  const out: number[] = [0xff, 0xd8];
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) throw new Error('expected marker');
    const marker = bytes[pos + 1];
    if (marker === undefined) throw new Error('truncated marker');
    if (marker === 0xd9) {
      out.push(0xff, 0xd9);
      return new Uint8Array(out);
    }
    if (marker === 0xda) {
      // Entropy-coded data from SOS to the end, copied verbatim.
      out.push(...bytes.subarray(pos));
      return new Uint8Array(out);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(0xff, marker);
      pos += 2;
      continue;
    }
    if (pos + 4 > bytes.length) throw new Error('truncated segment');
    const length = readU16BE(bytes, pos + 2);
    if (length < 2 || pos + 2 + length > bytes.length) throw new Error('bad segment length');
    if (marker !== 0xe1 && marker !== 0xed) {
      out.push(...bytes.subarray(pos, pos + 2 + length));
    }
    pos += 2 + length;
  }
  throw new Error('missing SOS');
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROPPED_CHUNKS = ['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME'];

function stripPng(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes.length < PNG_SIGNATURE.length) throw new Error('truncated png');
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) throw new Error('bad png signature');
  }
  const out: number[] = Array.from(bytes.subarray(0, 8));
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = readU32BE(bytes, pos);
    const end = pos + 12 + length;
    if (end > bytes.length) throw new Error('truncated chunk');
    const type = readFourCC(bytes, pos + 4);
    if (!PNG_DROPPED_CHUNKS.includes(type)) {
      out.push(...bytes.subarray(pos, end));
    }
    pos = end;
    if (type === 'IEND') return new Uint8Array(out);
  }
  throw new Error('missing IEND');
}

function stripWebp(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes.length < 12) throw new Error('truncated webp');
  if (readFourCC(bytes, 0) !== 'RIFF' || readFourCC(bytes, 8) !== 'WEBP') {
    throw new Error('bad riff header');
  }
  const out: number[] = Array.from(bytes.subarray(0, 12));
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = readFourCC(bytes, pos);
    const size = readU32LE(bytes, pos + 4);
    const dataEnd = pos + 8 + size;
    if (dataEnd > bytes.length) throw new Error('truncated chunk');
    const chunkEnd = dataEnd + (size % 2);
    if (chunkEnd > bytes.length) throw new Error('missing pad byte');
    if (id !== 'EXIF ' && id !== 'XMP ') {
      out.push(...bytes.subarray(pos, chunkEnd));
    }
    pos = chunkEnd;
  }
  if (pos !== bytes.length) throw new Error('trailing bytes');
  const riffSize = out.length - 8;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >>> 8) & 0xff;
  out[6] = (riffSize >>> 16) & 0xff;
  out[7] = (riffSize >>> 24) & 0xff;
  return new Uint8Array(out);
}

// Item 11.2: scrub runs BEFORE encryption, so the server and every
// recipient only ever see the scrubbed bytes. Failure rejects the file —
// sending unscrubbed media is never an option.
export function scrubPayload(
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
): Uint8Array<ArrayBuffer> {
  if (mime.startsWith('image/')) return stripImageMetadata(bytes, mime);
  if (mime === 'video/mp4' || mime === 'video/quicktime' || mime === 'audio/mp4') {
    return remuxMp4(bytes);
  }
  if (mime === 'video/webm' || mime === 'audio/webm') return stripWebmMetadata(bytes);
  if (mime === 'audio/mpeg') return stripMp3(bytes);
  // Documents/files: opaque ciphertext to the server; inner metadata is
  // the sender's choice (documented known limit).
  return bytes;
}

// Drop the leading ID3v2 tag and the trailing ID3v1 tag from mp3 files.
function stripMp3(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  let start = 0;
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const flags = bytes[5] as number;
    const size =
      (((bytes[6] as number) & 0x7f) << 21) |
      (((bytes[7] as number) & 0x7f) << 14) |
      (((bytes[8] as number) & 0x7f) << 7) |
      ((bytes[9] as number) & 0x7f);
    start = 10 + size + ((flags & 0x10) !== 0 ? 10 : 0);
    if (start > bytes.length) throw new Error('bad id3v2 size');
  }
  let end = bytes.length;
  if (
    end - start >= 128 &&
    bytes[end - 128] === 0x54 &&
    bytes[end - 127] === 0x41 &&
    bytes[end - 126] === 0x47
  ) {
    end -= 128;
  }
  if (start === 0 && end === bytes.length) return bytes;
  if (start >= end) throw new Error('empty mp3 after strip');
  return bytes.slice(start, end);
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number);
}
function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] as number) << 24) |
      ((bytes[offset + 1] as number) << 16) |
      ((bytes[offset + 2] as number) << 8) |
      (bytes[offset + 3] as number)) >>>
    0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] as number,
    bytes[offset + 1] as number,
    bytes[offset + 2] as number,
    bytes[offset + 3] as number,
  );
}

// ── Send pipeline (C.1) ─────────────────────────────────────────────────

function sanitizeFileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip control chars from user filenames
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '');
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
}

function readImageSize(
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
): Promise<{ readonly w: number; readonly h: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        resolve({ w: image.naturalWidth, h: image.naturalHeight });
      } else {
        reject(new MediaError('Could not process that file.'));
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new MediaError('Could not process that file.'));
    };
    image.src = url;
  });
}

export function apiBase(): string {
  return (import.meta.env['VITE_API_URL'] as string | undefined) ?? '';
}

function roomQuery(room: string | undefined): string {
  return room !== undefined && room.length > 0 ? `?room=${encodeURIComponent(room)}` : '';
}

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const value = (body as { readonly error: unknown }).error;
      return typeof value === 'string' ? value : null;
    }
    return null;
  } catch {
    return null;
  }
}

// Shared failure mapping for every media write (single-shot, parts,
// commit). Storage pressure is 507 storage_full (item 11.4); the older
// 429 quota_exceeded shape is still understood for rolling deploys.
async function mapUploadError(response: Response): Promise<MediaError> {
  if (response.status === 401) return new MediaError('Not connected. Please try again.');
  if (response.status === 413) return new MediaError('File is too large.');
  if (response.status === 507)
    return new MediaError('Server storage is full. Please try again later.');
  if (response.status === 429) {
    if ((await readErrorCode(response)) === 'quota_exceeded') {
      return new MediaError('Server storage is full. Please try again later.');
    }
    return new MediaError('Too many uploads. Please wait a moment.');
  }
  return new MediaError('Upload failed. Please try again.');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function putMediaBlob(
  fileId: string,
  bytes: Uint8Array<ArrayBuffer>,
  token: string,
  room?: string,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/media/${fileId}${roomQuery(room)}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: bytes,
    });
  } catch {
    throw new MediaError('Upload failed. Please try again.');
  }
  if (response.ok) return;
  throw await mapUploadError(response);
}

// ── Chunked encryption + upload (item 11.1) ─────────────────────────────

// Per-chunk nonce: the base iv with the chunk index XORed little-endian
// into the first four bytes. Chunk 0 uses the plain iv; every later chunk
// differs, so one key/iv pair never seals two chunks of the same file.
export function chunkNonce(iv: Uint8Array<ArrayBuffer>, index: number): Uint8Array<ArrayBuffer> {
  const nonce = iv.slice();
  nonce[0] = (nonce[0] as number) ^ (index & 0xff);
  nonce[1] = (nonce[1] as number) ^ ((index >>> 8) & 0xff);
  nonce[2] = (nonce[2] as number) ^ ((index >>> 16) & 0xff);
  nonce[3] = (nonce[3] as number) ^ ((index >>> 24) & 0xff);
  return nonce;
}

// Wire part length: plaintext chunk plus the 16-byte GCM tag (mirrors the
// backend's exact-size validation: non-last parts are chunkSize, the last
// is total − chunkSize·(n−1)).
const WIRE_CHUNK_SIZE = CONSTANTS.UPLOAD_CHUNK_SIZE + 16;

type UploadedCrypto = {
  readonly sha256: string;
  readonly n?: number;
  readonly cs?: number;
};

function concatBytes(parts: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function putPart(
  fileId: string,
  index: number,
  bytes: Uint8Array<ArrayBuffer>,
  token: string,
  planHeaders: Record<string, string>,
  query: string,
): Promise<boolean> {
  for (let retry = 0; retry < 4; retry += 1) {
    let response: Response;
    try {
      response = await fetch(`${apiBase()}/media/${fileId}/part/${index}${query}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          ...planHeaders,
        },
        body: bytes,
      });
    } catch {
      return false; // network failure — caller re-checks what landed
    }
    if (response.ok) return true;
    if (response.status === 429 && (await readErrorCode(response)) === 'rate_limited') {
      await delay(150 * (retry + 1));
      continue;
    }
    throw await mapUploadError(response);
  }
  throw new MediaError('Too many uploads. Please wait a moment.');
}

async function missingParts(
  fileId: string,
  token: string,
  all: readonly number[],
): Promise<number[]> {
  try {
    const response = await fetch(`${apiBase()}/media/${fileId}/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return [...all]; // 404 = session gone → re-upload all
    const body: unknown = await response.json();
    const raw = (body as { readonly parts: unknown }).parts;
    if (!Array.isArray(raw)) return [...all];
    const have = new Set(
      raw.filter((value): value is number => typeof value === 'number' && Number.isInteger(value)),
    );
    return all.filter((index) => !have.has(index));
  } catch {
    return [...all];
  }
}

async function postCommit(fileId: string, token: string, query: string): Promise<Response | null> {
  try {
    return await fetch(`${apiBase()}/media/${fileId}/commit${query}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    return null;
  }
}

// Upload every ciphertext part with resume: on any interruption the client
// asks `status` what the server holds and re-sends only the gaps. The
// server never sees plaintext; parts are reusable ciphertext.
async function uploadParts(
  fileId: string,
  parts: readonly Uint8Array<ArrayBuffer>[],
  token: string,
  room: string | undefined,
): Promise<void> {
  const n = parts.length;
  let total = 0;
  for (const part of parts) total += part.length;
  const query = roomQuery(room);
  const planHeaders: Record<string, string> = {
    'X-Upload-Total': String(total),
    'X-Upload-Chunks': String(n),
    'X-Upload-Chunk-Size': String(WIRE_CHUNK_SIZE),
  };
  const all = Array.from({ length: n }, (_, index) => index);
  let missing = all;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let networkFailure = false;
    for (const index of missing) {
      const stored = await putPart(
        fileId,
        index,
        parts[index] as Uint8Array<ArrayBuffer>,
        token,
        planHeaders,
        query,
      );
      if (!stored) {
        networkFailure = true;
        break;
      }
    }

    if (!networkFailure) {
      const commit = await postCommit(fileId, token, query);
      if (commit === null) continue; // network blip — status next round
      if (commit.ok) return;
      if (commit.status === 409) {
        // Session gone (restart / idle sweep): top up whatever survived.
        missing = await missingParts(fileId, token, all);
        continue;
      }
      throw await mapUploadError(commit);
    }

    missing = await missingParts(fileId, token, all);
  }

  throw new MediaError('Upload failed. Please try again.');
}

async function encryptAndUpload(
  payload: Uint8Array<ArrayBuffer>,
  fileId: string,
  key: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  token: string,
  room: string | undefined,
): Promise<UploadedCrypto> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, [
    'encrypt',
  ]);

  if (payload.length <= CONSTANTS.UPLOAD_CHUNK_SIZE) {
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, payload),
    );
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
    await putMediaBlob(fileId, ciphertext, token, room);
    return { sha256: bytesToBase64(digest) };
  }

  const cs = CONSTANTS.UPLOAD_CHUNK_SIZE;
  const n = Math.ceil(payload.length / cs);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let index = 0; index < n; index += 1) {
    const plain = payload.subarray(index * cs, Math.min(payload.length, (index + 1) * cs));
    const nonce = chunkNonce(iv, index);
    parts.push(
      new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cryptoKey, plain)),
    );
  }
  const ciphertext = concatBytes(parts);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
  await uploadParts(fileId, parts, token, room);
  return { sha256: bytesToBase64(digest), n, cs };
}

export type UploadOptions = {
  readonly durationSeconds?: number | undefined;
  // Room claim (item 11.4): group id for group media, absent for DMs.
  readonly room?: string | undefined;
};

export async function prepareAndUpload(
  file: File,
  token: string,
  options?: UploadOptions,
): Promise<MediaDescriptor> {
  try {
    if (token.length === 0) throw new MediaError('Not connected. Please try again.');

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 0) throw new MediaError('Could not process that file.');

    const mime = file.type !== '' ? file.type : (mimeForFileName(file.name) ?? '');
    const isFile = isFileMime(mime);
    if (!isFile && !MEDIA_MIME_ALLOWLIST.includes(mime)) {
      throw new MediaError('Unsupported file type.');
    }
    const sizeCap = isFile ? CONSTANTS.MAX_FILE_BYTES : CONSTANTS.MAX_MEDIA_BYTES;
    if (bytes.length > sizeCap) {
      throw new MediaError(
        isFile ? 'File is too large (100 MB max).' : 'File is too large (16 MB max).',
      );
    }

    // Item 11.2: scrub before encrypt — failure rejects the send.
    let payload = bytes;
    let width: number | undefined;
    let height: number | undefined;
    if (mime.startsWith('image/')) {
      payload = stripImageMetadata(bytes, mime);
      const dimensions = await readImageSize(payload, mime);
      width = dimensions.w;
      height = dimensions.h;
    } else {
      try {
        payload = scrubPayload(bytes, mime);
      } catch (error) {
        if (error instanceof MediaError) throw error;
        throw new MediaError('Could not remove metadata from this file. Please try another file.');
      }
    }

    const fileId = crypto.randomUUID();
    const key = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const uploaded = await encryptAndUpload(payload, fileId, key, iv, token, options?.room);

    const base = {
      t: 'media' as const,
      v: 1 as const,
      fileId,
      key: bytesToBase64(key),
      iv: bytesToBase64(iv),
      sha256: uploaded.sha256,
      mime,
      size: payload.length,
      ...(uploaded.n !== undefined && uploaded.cs !== undefined
        ? { n: uploaded.n, cs: uploaded.cs }
        : {}),
    };
    const name = sanitizeFileName(file.name);
    // Voice recordings carry their duration; anything outside (0, 300] is
    // dropped so the descriptor always stays parseable (B2).
    const duration =
      options?.durationSeconds !== undefined &&
      options.durationSeconds > 0 &&
      options.durationSeconds <= 300
        ? options.durationSeconds
        : undefined;
    const withDuration = duration !== undefined ? { ...base, d: duration } : base;
    if (width !== undefined && height !== undefined) {
      if (name.length > 0) return { ...withDuration, w: width, h: height, name };
      return { ...withDuration, w: width, h: height };
    }
    if (name.length > 0) return { ...withDuration, name };
    return withDuration;
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError('Upload failed. Please try again.');
  }
}

// ── Fetch pipeline (C.3): verify, then decrypt ──────────────────────────

export type MediaFetchResult =
  | { readonly status: 'ready'; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly status: 'expired' }
  | { readonly status: 'error' };

export function downloadAndDecrypt(
  descriptor: MediaDescriptor,
  token: string | null,
): Promise<MediaFetchResult> {
  return downloadAndDecryptInner(descriptor, token);
}

async function downloadAndDecryptInner(
  descriptor: MediaDescriptor,
  token: string | null,
): Promise<MediaFetchResult> {
  // An absent token is an auth failure: show the error but do not cache it,
  // so the bubble can retry once a token arrives.
  if (token === null || token.length === 0) return { status: 'error' };

  const cached = getCached(descriptor.fileId);
  if (cached !== undefined && cached.status !== 'ready') return { status: cached.status };

  let response: Response;
  try {
    response = await fetch(`${apiBase()}/media/${descriptor.fileId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }
  if (response.status === 404) {
    putCached(descriptor.fileId, { status: 'expired' });
    return { status: 'expired' };
  }
  if (response.status === 401) return { status: 'error' };
  if (!response.ok) {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }

  let ciphertext: Uint8Array<ArrayBuffer>;
  try {
    ciphertext = new Uint8Array(await response.arrayBuffer());
  } catch {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }

  const expected = base64ToBytes(descriptor.sha256);
  let actual: Uint8Array;
  try {
    actual = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
  } catch {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }
  if (expected === null || !bytesEqual(expected, actual)) {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }

  try {
    const keyBytes = base64ToBytes(descriptor.key);
    const ivBytes = base64ToBytes(descriptor.iv);
    if (keyBytes === null || ivBytes === null) throw new Error('bad descriptor');
    const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'decrypt',
    ]);
    // Chunked descriptors (n > 1) were sealed part-by-part with derived
    // nonces; single-shot descriptors decrypt whole with the base iv.
    const plain =
      descriptor.n !== undefined && descriptor.cs !== undefined && descriptor.n > 1
        ? decryptChunked(ciphertext, descriptor, ivBytes, cryptoKey)
        : crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, cryptoKey, ciphertext);
    const bytes = new Uint8Array(await plain);
    if (bytes.length !== descriptor.size) throw new Error('size mismatch');
    return { status: 'ready', bytes };
  } catch {
    putCached(descriptor.fileId, { status: 'error' });
    return { status: 'error' };
  }
}

// Reassemble + decrypt the n independently sealed parts. The whole-blob
// sha256 was already verified above, so structure errors here mean a
// malformed descriptor — fail closed.
async function decryptChunked(
  ciphertext: Uint8Array<ArrayBuffer>,
  descriptor: MediaDescriptor,
  ivBytes: Uint8Array<ArrayBuffer>,
  cryptoKey: CryptoKey,
): Promise<ArrayBuffer> {
  const n = descriptor.n as number;
  const cs = descriptor.cs as number;
  const wireChunk = cs + 16;
  const lastPlain = descriptor.size - (n - 1) * cs;
  const expectedTotal = (n - 1) * wireChunk + lastPlain + 16;
  if (lastPlain <= 0 || lastPlain > cs || ciphertext.length !== expectedTotal) {
    throw new Error('bad chunk layout');
  }
  const out = new Uint8Array(descriptor.size);
  let offset = 0;
  for (let index = 0; index < n; index += 1) {
    const partEnd = index < n - 1 ? (index + 1) * wireChunk : ciphertext.length;
    const part = ciphertext.subarray(index * wireChunk, partEnd);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: chunkNonce(ivBytes, index) },
      cryptoKey,
      part,
    );
    out.set(new Uint8Array(plain), offset);
    offset += plain.byteLength;
  }
  if (offset !== descriptor.size) throw new Error('assembled size mismatch');
  return out.buffer as ArrayBuffer;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ── Session cache of fetch results ──────────────────────────────────────

export type MediaCacheEntry =
  | { readonly status: 'ready'; readonly blobUrl: string }
  | { readonly status: 'expired' }
  | { readonly status: 'error' };

const mediaCache = new Map<string, MediaCacheEntry>();

export function getCached(fileId: string): MediaCacheEntry | undefined {
  return mediaCache.get(fileId);
}

export function putCached(fileId: string, entry: MediaCacheEntry): void {
  mediaCache.set(fileId, entry);
}

export function clearMediaCache(): void {
  for (const entry of mediaCache.values()) {
    if (entry.status === 'ready') URL.revokeObjectURL(entry.blobUrl);
  }
  mediaCache.clear();
}
