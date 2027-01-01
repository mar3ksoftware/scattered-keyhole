// ── Item 15.3: panic (duress) PIN + local wipe ──
// Fully local: the record is a salted PBKDF2 hash in localStorage and the
// wipe only destroys this device's state. No event is ever emitted — the
// server learns nothing, which is the whole point of a duress path.

const STORAGE_KEY = 'sk.panicPin';
const PIN_PATTERN = /^\d{4,6}$/;
const SALT_BYTES = 16;
const KEY_BITS = 256;
// Interactive-login cost: a 4-6 digit PIN is a small space, so the hash
// must be expensive to grind offline (mirrors the mobile client).
export const PANIC_PIN_PBKDF2_ITERATIONS = 100_000;

// The E2EE store the wipe destroys: identity keypair + peer keys.
export const E2EE_DB_NAME = 'scattered-keyhole-e2ee';

// Account-scoped localStorage keys the wipe destroys. Device preferences
// (theme, privacy mode, audio) and the panic-PIN record itself stay: they
// carry no account data, and keeping the record leaves the duress path
// armed on what now looks like a fresh install.
export const WIPED_LOCAL_STORAGE_KEYS = [
  'sk.avatars',
  'sk.blocked',
  'sk.deviceId',
  'sk.linkedDevice',
] as const;

type PanicPinRecord = {
  readonly v: 1;
  readonly salt: string;
  readonly hash: string;
};

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function unhex(value: string): Uint8Array<ArrayBuffer> {
  // Backed by a plain ArrayBuffer (not SharedArrayBuffer) so the result
  // is a valid BufferSource for deriveBits under every TS lib.
  const out = new Uint8Array(new ArrayBuffer(value.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function subtle(): SubtleCrypto | null {
  const cryptoApi = globalThis.crypto;
  return cryptoApi?.subtle ?? null;
}

async function derive(pin: string, saltHex: string, iterations: number): Promise<string> {
  const api = subtle();
  if (api === null) throw new Error('Web Crypto unavailable');
  const key = await api.importKey('raw', new TextEncoder().encode(pin), { name: 'PBKDF2' }, false, [
    'deriveBits',
  ]);
  const bits = await api.deriveBits(
    { name: 'PBKDF2', salt: unhex(saltHex), iterations, hash: 'SHA-256' },
    key,
    KEY_BITS,
  );
  return hex(new Uint8Array(bits));
}

function readRecord(): PanicPinRecord | null {
  const store = storage();
  if (store === null) return null;
  const raw = store.getItem(STORAGE_KEY);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Partial<PanicPinRecord>;
    if (record.v !== 1) return null;
    if (typeof record.salt !== 'string' || record.salt.length === 0) return null;
    if (typeof record.hash !== 'string' || record.hash.length === 0) return null;
    return { v: 1, salt: record.salt, hash: record.hash };
  } catch {
    return null;
  }
}

export function hasPanicPin(): boolean {
  return readRecord() !== null;
}

// Arms (or re-arms) the duress path. The PIN itself is never stored —
// only a per-arm random salt and its PBKDF2 hash.
export async function setPanicPin(pin: string): Promise<void> {
  if (!PIN_PATTERN.test(pin)) throw new Error('Panic PIN must be 4-6 digits');
  const api = globalThis.crypto;
  if (api === null || api === undefined) throw new Error('Web Crypto unavailable');
  const salt = hex(api.getRandomValues(new Uint8Array(SALT_BYTES)));
  const hash = await derive(pin, salt, PANIC_PIN_PBKDF2_ITERATIONS);
  storage()?.setItem(STORAGE_KEY, JSON.stringify({ v: 1, salt, hash } satisfies PanicPinRecord));
}

export function clearPanicPin(): void {
  storage()?.removeItem(STORAGE_KEY);
}

// False when nothing is armed or the input is not PIN-shaped — the login
// form then falls through to the ordinary password/PIN path.
export async function matchesPanicPin(pin: string): Promise<boolean> {
  if (!PIN_PATTERN.test(pin)) return false;
  const record = readRecord();
  if (record === null) return false;
  const hash = await derive(pin, record.salt, PANIC_PIN_PBKDF2_ITERATIONS);
  return hash === record.hash;
}

// The login form's duress gate: a panic PIN typed with no password. The
// password stays required for a real sign-in, so a reused PIN can never
// trigger the wipe by accident.
export async function isPanicUnlock(password: string, pin: string): Promise<boolean> {
  if (password !== '' || pin === '') return false;
  return matchesPanicPin(pin);
}

// Drops the local E2EE store (identity keypair + peer keys). Best-effort:
// a blocked delete still resolves so the wipe never stalls on it.
export async function deleteE2eeDb(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(E2EE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

// The duress wipe itself: local state only, no network traffic of any
// kind. Returns once the stores are gone (or best-effort attempted).
export async function wipeLocalIdentity(): Promise<void> {
  await deleteE2eeDb();
  const store = storage();
  if (store === null) return;
  for (const key of WIPED_LOCAL_STORAGE_KEYS) {
    try {
      store.removeItem(key);
    } catch {
      // A locked-down storage must not abort the rest of the wipe.
    }
  }
}
