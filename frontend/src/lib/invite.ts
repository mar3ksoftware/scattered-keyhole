// ── Item 12.1: invite link build/parse (web) ──
// Link format: sk://join?room=<groupId>&key=<base64url 32 bytes>.
// Web also accepts the bare ?join=<url-encoded link> query param and raw
// pasted links. The plaintext key lives only in the link; the server is
// ever shown base64url(sha256(key)).

import QRCode from 'qrcode';

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export type InviteLink = {
  readonly room: string;
  readonly key: string;
};

export function buildInviteLink(room: string, key: string): string {
  return `sk://join?room=${encodeURIComponent(room)}&key=${encodeURIComponent(key)}`;
}

// Accepts a full URL carrying ?join=, a raw ?join= query string, or a
// pasted sk:// link. Anything malformed returns null — never throws.
export function parseInviteLink(raw: string): InviteLink | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;

  // Full URL (or path) with ?join=<encoded link>: unwrap once and re-parse.
  const joinParam = findJoinParam(trimmed);
  if (joinParam !== null) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(joinParam);
    } catch {
      return null;
    }
    // Guard against recursive ?join= payloads.
    if (decoded.includes('?join=')) return null;
    return parseSkLink(decoded);
  }
  return parseSkLink(trimmed);
}

// Pull the `join` query parameter out of a URL or query string without
// using URL() — relative and scheme-less inputs must parse too.
function findJoinParam(value: string): string | null {
  const queryStart = value.indexOf('?');
  if (queryStart === -1) return null;
  const query = value.slice(queryStart + 1);
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    if (pair.slice(0, eq) === 'join') return pair.slice(eq + 1);
  }
  return null;
}

function parseSkLink(value: string): InviteLink | null {
  if (!value.startsWith('sk://join?')) return null;
  const query = value.slice('sk://join?'.length);
  let room: string | null = null;
  let key: string | null = null;
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1) return null;
    const name = pair.slice(0, eq);
    const rawValue = pair.slice(eq + 1);
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      return null;
    }
    if (name === 'room') {
      if (room !== null) return null;
      room = decoded;
    } else if (name === 'key') {
      if (key !== null) return null;
      key = decoded;
    }
    // Unknown params are ignored (forward compatible).
  }
  if (room === null || key === null) return null;
  if (room.length < 1 || room.length > 128) return null;
  if (!KEY_RE.test(key)) return null;
  return { room, key };
}

// 32 random bytes as base64url — the plaintext join key.
export function generateInviteKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// base64url(sha256(key)) — the only key material ever sent to the server.
export async function inviteKeyHash(key: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)),
  );
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// QR data URL for the invite dialog (client-side rendering; the QR encodes
// the sk:// link with the plaintext key — it never leaves the device).
export async function renderInviteQr(link: string): Promise<string> {
  return QRCode.toDataURL(link, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
}
