// ── Item 14: stable device identity (web) ──────────────────────────────
// The browser's own device id is generated once and kept in localStorage so
// every auth payload (join/register/login) re-attaches the same row.
// Linked-device ids are derived from the pairing encPub — the same formula
// as the backend (`dev_` + base64url(sha256(encPub)).slice(0, 22)) so both
// sides address the same row.

const SELF_DEVICE_KEY = 'sk.deviceId';
const LINKED_DEVICE_KEY = 'sk.linkedDevice';

let memoryFallback: string | undefined;

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `dev_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(SELF_DEVICE_KEY);
    if (stored !== null && stored.length > 0) return stored;
    const fresh = randomId();
    localStorage.setItem(SELF_DEVICE_KEY, fresh);
    return fresh;
  } catch {
    // Private-mode/storage-blocked: stable for the tab, never throws.
    memoryFallback ??= randomId();
    return memoryFallback;
  }
}

export async function linkedDeviceId(encPub: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encPub));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `dev_${b64.slice(0, 22)}`;
}

export function loginMessage(deviceId: string, ts: number): string {
  return `sk-device-login:v1:${deviceId}:${ts}`;
}

// ── Linked-device credential (this browser IS a linked device) ─────────
// Persisted after a successful pairing so future boots can device:login
// without a password. Contains only key material this device already owns.

export type LinkedDeviceRecord = {
  readonly deviceId: string;
  readonly username: string;
  readonly cert: string;
  // ECDSA P-256 private key (JWK) used to sign the device:login message.
  readonly sigPrivJwk: JsonWebKey;
};

export function loadLinkedDevice(): LinkedDeviceRecord | null {
  try {
    const raw = localStorage.getItem(LINKED_DEVICE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Partial<LinkedDeviceRecord>;
    if (
      typeof record.deviceId !== 'string' ||
      typeof record.username !== 'string' ||
      typeof record.cert !== 'string' ||
      typeof record.sigPrivJwk !== 'object' ||
      record.sigPrivJwk === null
    ) {
      return null;
    }
    return {
      deviceId: record.deviceId,
      username: record.username,
      cert: record.cert,
      sigPrivJwk: record.sigPrivJwk,
    };
  } catch {
    return null;
  }
}

export function saveLinkedDevice(record: LinkedDeviceRecord): void {
  try {
    localStorage.setItem(LINKED_DEVICE_KEY, JSON.stringify(record));
  } catch {
    // Storage unavailable — the record lives for this tab only.
  }
}

export function clearLinkedDevice(): void {
  try {
    localStorage.removeItem(LINKED_DEVICE_KEY);
  } catch {
    // ignore
  }
}
