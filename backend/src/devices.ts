import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DeviceDto } from './types';
import { CONSTANTS, type UserId } from './types';

// ── Item 14: device registry + pairing board ───────────────────────────
//
// DeviceStore is durable (SQLite): rows are the server's knowledge of a
// user's devices — public keys, cert, expiry, revocation, push token.
// PairingBoard is memory-only (10min TTL): a pairing session dies with a
// server restart, which only cancels a pending pair — nothing secret is
// stored beyond the session.

export type DeviceRow = {
  readonly userId: string;
  readonly username: string;
  readonly deviceId: string;
  readonly name: string;
  readonly kind: 'self' | 'linked';
  readonly encPub: string | null;
  readonly sigPub: string | null;
  readonly cert: string | null;
  readonly certSig: string | null;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly expiresAt: number | null;
  readonly revoked: boolean;
  readonly pushToken: string | null;
  readonly pushPlatform: 'fcm' | 'apns' | null;
  readonly pushEnabled: boolean;
};

// Linked device ids are derived from the device's encPub so a re-pair of the
// same keys addresses the same row (and no two devices can claim one id).
export function linkedDeviceId(encPub: string): string {
  const digest = createHash('sha256').update(encPub, 'utf8').digest('base64url');
  return `dev_${digest.slice(0, 22)}`;
}

export class DeviceStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id    TEXT NOT NULL,
        user_id      TEXT NOT NULL,
        username     TEXT NOT NULL,
        name         TEXT NOT NULL DEFAULT '',
        kind         TEXT NOT NULL DEFAULT 'self',
        enc_pub      TEXT,
        sig_pub      TEXT,
        cert         TEXT,
        cert_sig     TEXT,
        created_at   INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at   INTEGER,
        revoked      INTEGER NOT NULL DEFAULT 0,
        push_token   TEXT,
        push_platform TEXT,
        push_enabled INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, device_id)
      );
    `);
  }

  // Password/guest auth with a deviceId: create or touch the self row.
  // A matching linked row keeps its kind and key material (never demoted).
  upsertSelf(userId: string, username: string, deviceId: string, name?: string): void {
    const now = Date.now();
    this.#db.run(
      `INSERT INTO devices
         (device_id, user_id, username, name, kind, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, 'self', ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         username = excluded.username,
         name = CASE WHEN devices.name = '' THEN excluded.name ELSE devices.name END`,
      [deviceId, userId, username, name ?? '', now, now],
    );
  }

  touch(userId: string, deviceId: string): void {
    this.#db.run('UPDATE devices SET last_seen_at = ? WHERE user_id = ? AND device_id = ?', [
      Date.now(),
      userId,
      deviceId,
    ]);
  }

  // Approval writes the linked row. Cap: MAX_LINKED_DEVICES active (not
  // revoked, not expired) linked rows per user — checked by the caller's
  // countActiveLinked and enforced here as a final guard.
  insertLinked(row: {
    userId: string;
    username: string;
    deviceId: string;
    name: string;
    encPub: string;
    sigPub: string;
    cert: string;
    certSig: string;
    expiresAt: number;
  }): 'ok' | 'limit' {
    const active = this.countActiveLinked(row.userId);
    const existing = this.get(row.userId, row.deviceId);
    if (existing === undefined && active >= CONSTANTS.MAX_LINKED_DEVICES) {
      return 'limit';
    }
    const now = Date.now();
    this.#db.run(
      `INSERT INTO devices
         (device_id, user_id, username, name, kind, enc_pub, sig_pub, cert, cert_sig,
          created_at, last_seen_at, expires_at, revoked)
       VALUES (?, ?, ?, ?, 'linked', ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         name = excluded.name,
         sig_pub = excluded.sig_pub,
         cert = excluded.cert,
         cert_sig = excluded.cert_sig,
         last_seen_at = excluded.last_seen_at,
         expires_at = excluded.expires_at,
         revoked = 0`,
      [
        row.deviceId,
        row.userId,
        row.username,
        row.name,
        row.encPub,
        row.sigPub,
        row.cert,
        row.certSig,
        now,
        now,
        row.expiresAt,
      ],
    );
    return 'ok';
  }

  get(userId: string, deviceId: string): DeviceRow | undefined {
    const rec = this.#db
      .query(
        `SELECT device_id, user_id, username, name, kind, enc_pub, sig_pub, cert, cert_sig,
                created_at, last_seen_at, expires_at, revoked, push_token, push_platform,
                push_enabled
         FROM devices WHERE user_id = ? AND device_id = ?`,
      )
      .get(userId, deviceId) as Record<string, unknown> | null | undefined;
    return rec === undefined || rec === null ? undefined : toRow(rec);
  }

  // device:login has no userId yet — linked ids are sha256-derived and
  // therefore globally unique by construction; self rows have no sig_pub
  // and are never device-login targets.
  getByDeviceIdForLogin(deviceId: string): DeviceRow | undefined {
    const rec = this.#db
      .query(
        `SELECT device_id, user_id, username, name, kind, enc_pub, sig_pub, cert, cert_sig,
                created_at, last_seen_at, expires_at, revoked, push_token, push_platform,
                push_enabled
         FROM devices WHERE device_id = ? AND sig_pub IS NOT NULL LIMIT 1`,
      )
      .get(deviceId) as Record<string, unknown> | null | undefined;
    return rec === undefined || rec === null ? undefined : toRow(rec);
  }

  list(userId: string): DeviceRow[] {
    const recs = this.#db
      .query(
        `SELECT device_id, user_id, username, name, kind, enc_pub, sig_pub, cert, cert_sig,
                created_at, last_seen_at, expires_at, revoked, push_token, push_platform,
                push_enabled
         FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC`,
      )
      .all(userId) as Record<string, unknown>[];
    return recs.map(toRow);
  }

  toDto(row: DeviceRow, connected: boolean): DeviceDto {
    return {
      deviceId: row.deviceId,
      name: row.name,
      kind: row.kind,
      createdAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      expiresAt: row.expiresAt,
      revoked: row.revoked,
      pushEnabled: row.pushEnabled,
      // The token itself never leaves the server (addressing secret).
      tokenSet: row.pushToken !== null,
      connected,
    };
  }

  countActiveLinked(userId: string): number {
    const rec = this.#db
      .query(
        `SELECT COUNT(*) AS n FROM devices
         WHERE user_id = ? AND kind = 'linked' AND revoked = 0 AND expires_at > ?`,
      )
      .get(userId, Date.now()) as { n: number };
    return rec.n;
  }

  revoke(userId: string, deviceId: string): DeviceRow | undefined {
    const row = this.get(userId, deviceId);
    if (row === undefined) return undefined;
    this.#db.run(
      `UPDATE devices SET revoked = 1, push_token = NULL, push_enabled = 0, push_platform = NULL
       WHERE user_id = ? AND device_id = ?`,
      [userId, deviceId],
    );
    return row;
  }

  registerPushToken(
    userId: string,
    deviceId: string,
    token: string,
    platform: 'fcm' | 'apns',
  ): boolean {
    const res = this.#db.run(
      `UPDATE devices SET push_token = ?, push_platform = ?, last_seen_at = ?
       WHERE user_id = ? AND device_id = ? AND revoked = 0
         AND (kind = 'self' OR expires_at > ?)`,
      [token, platform, Date.now(), userId, deviceId, Date.now()],
    );
    return res.changes > 0;
  }

  setPushEnabled(userId: string, deviceId: string, enabled: boolean): boolean {
    const res = this.#db.run(
      `UPDATE devices SET push_enabled = ?, last_seen_at = ?
       WHERE user_id = ? AND device_id = ? AND revoked = 0
         AND (kind = 'self' OR expires_at > ?)`,
      [enabled ? 1 : 0, Date.now(), userId, deviceId, Date.now()],
    );
    return res.changes > 0;
  }

  // Opted-in, token-bearing, non-revoked rows — the push fan-out set.
  // An expired linked-device cert must not keep ringing: only 'self' rows
  // (no expiry) or linked rows whose cert is still current qualify.
  pushTargets(userId: string): DeviceRow[] {
    const recs = this.#db
      .query(
        `SELECT device_id, user_id, username, name, kind, enc_pub, sig_pub, cert, cert_sig,
                created_at, last_seen_at, expires_at, revoked, push_token, push_platform,
                push_enabled
         FROM devices
         WHERE user_id = ? AND push_enabled = 1 AND push_token IS NOT NULL AND revoked = 0
           AND (kind = 'self' OR expires_at > ?)`,
      )
      .all(userId, Date.now()) as Record<string, unknown>[];
    return recs.map(toRow);
  }

  // FCM said the token is dead — drop just the token, keep the row.
  clearToken(userId: string, deviceId: string): void {
    this.#db.run(
      'UPDATE devices SET push_token = NULL, push_platform = NULL WHERE user_id = ? AND device_id = ?',
      [userId, deviceId],
    );
  }

  destroy(): void {
    this.#db.close();
  }
}

function toRow(rec: Record<string, unknown>): DeviceRow {
  return {
    userId: String(rec['user_id']),
    username: String(rec['username']),
    deviceId: String(rec['device_id']),
    name: String(rec['name'] ?? ''),
    kind: rec['kind'] === 'linked' ? 'linked' : 'self',
    encPub: rec['enc_pub'] === null || rec['enc_pub'] === undefined ? null : String(rec['enc_pub']),
    sigPub: rec['sig_pub'] === null || rec['sig_pub'] === undefined ? null : String(rec['sig_pub']),
    cert: rec['cert'] === null || rec['cert'] === undefined ? null : String(rec['cert']),
    certSig:
      rec['cert_sig'] === null || rec['cert_sig'] === undefined ? null : String(rec['cert_sig']),
    createdAt: Number(rec['created_at']),
    lastSeenAt: Number(rec['last_seen_at']),
    expiresAt:
      rec['expires_at'] === null || rec['expires_at'] === undefined
        ? null
        : Number(rec['expires_at']),
    revoked: Number(rec['revoked']) === 1,
    pushToken:
      rec['push_token'] === null || rec['push_token'] === undefined
        ? null
        : String(rec['push_token']),
    pushPlatform:
      rec['push_platform'] === null || rec['push_platform'] === undefined
        ? null
        : rec['push_platform'] === 'apns'
          ? 'apns'
          : 'fcm',
    pushEnabled: Number(rec['push_enabled']) === 1,
  };
}

// ── Pairing board (memory only) ────────────────────────────────────────

export type PairingState = 'awaiting' | 'accepted' | 'approved' | 'denied';

export type PairingSession = {
  readonly pairingId: string;
  readonly code: string;
  readonly userId: UserId;
  readonly username: string;
  readonly approverDeviceId: string;
  // Fresh per-pairing signing pubkey from the creating device; the approve
  // signature must verify against it (the cert binds the secondary's keys).
  readonly signPub: string;
  readonly createdAt: number;
  state: PairingState;
  pending?: {
    readonly name: string;
    readonly encPub: string;
    readonly sigPub: string;
    readonly deviceId: string;
  };
  approved?: {
    readonly cert: string;
    readonly keyBlob: { readonly ciphertext: string; readonly iv: string };
    readonly deviceId: string;
  };
};

const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no 0/O/1/I/L/U

function randomPairingCode(length: number): string {
  // Rejection sampling: 256 % 30 != 0, so a plain `byte % 30` would make
  // the first 16 alphabet slots ~1.6% more likely (item-14 decision 9:
  // the code carries ~40 bits and must be uniform).
  const limit = 256 - (256 % PAIRING_ALPHABET.length); // 240
  let code = '';
  while (code.length < length) {
    for (const byte of randomBytes(length - code.length)) {
      if (byte >= limit) continue; // biased byte — draw again
      code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
      if (code.length === length) break;
    }
  }
  return code;
}

export class PairingBoard {
  #byId = new Map<string, PairingSession>();
  #byCode = new Map<string, string>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  create(input: {
    userId: UserId;
    username: string;
    approverDeviceId: string;
    signPub: string;
  }): PairingSession {
    this.#sweep();
    // Per-user cap: an account can only have a few codes in flight, so a
    // runaway client cannot grow the board without bound between TTLs.
    // Oldest awaiting session is evicted (its code simply stops working)
    // rather than rejecting — a stale code must never lock out a new pair.
    const awaiting = [...this.#byId.values()]
      .filter((s) => s.userId === input.userId && s.state === 'awaiting')
      .sort((a, b) => a.createdAt - b.createdAt);
    while (awaiting.length >= 3) {
      const oldest = awaiting.shift();
      if (oldest === undefined) break;
      this.#drop(oldest);
    }
    let code = randomPairingCode(CONSTANTS.PAIRING_CODE_LENGTH);
    while (this.#byCode.has(code)) {
      code = randomPairingCode(CONSTANTS.PAIRING_CODE_LENGTH);
    }
    const session: PairingSession = {
      pairingId: `pair_${randomBytes(16).toString('base64url')}`,
      code,
      userId: input.userId,
      username: input.username,
      approverDeviceId: input.approverDeviceId,
      signPub: input.signPub,
      createdAt: this.#now(),
      state: 'awaiting',
    };
    this.#byId.set(session.pairingId, session);
    this.#byCode.set(code, session.pairingId);
    return session;
  }

  // Single-use code: consumed on accept, so it cannot bind a second device.
  acceptByCode(
    code: string,
    input: { name: string; encPub: string; sigPub: string },
  ): PairingSession | undefined {
    this.#sweep();
    const pairingId = this.#byCode.get(code.trim().toUpperCase());
    if (pairingId === undefined) return undefined;
    const session = this.#byId.get(pairingId);
    if (session === undefined || session.state !== 'awaiting') return undefined;
    this.#byCode.delete(session.code);
    session.state = 'accepted';
    session.pending = { ...input, deviceId: linkedDeviceId(input.encPub) };
    return session;
  }

  get(pairingId: string): PairingSession | undefined {
    this.#sweep();
    const session = this.#byId.get(pairingId);
    if (session === undefined) return undefined;
    if (this.#now() - session.createdAt >= CONSTANTS.PAIRING_TTL_MS) {
      this.#drop(session);
      return undefined;
    }
    return session;
  }

  // Terminal states stay addressable until the TTL so both sides can read
  // the outcome; the session disappears once it ages out.
  markApproved(
    pairingId: string,
    approved: NonNullable<PairingSession['approved']>,
  ): PairingSession | undefined {
    const session = this.get(pairingId);
    if (session === undefined || session.state !== 'accepted') return undefined;
    session.state = 'approved';
    session.approved = approved;
    return session;
  }

  // Sessions waiting on THIS account's approval — replayed to any socket of
  // the approver on (re)auth so a mid-pairing reconnect still sees the ask.
  pendingForApprover(userId: string): PairingSession[] {
    this.#sweep();
    return [...this.#byId.values()].filter(
      (session) =>
        String(session.userId) === userId &&
        session.state === 'accepted' &&
        session.pending !== undefined,
    );
  }

  markDenied(pairingId: string): PairingSession | undefined {
    const session = this.get(pairingId);
    if (session === undefined || session.state === 'denied' || session.state === 'approved') {
      return undefined;
    }
    session.state = 'denied';
    return session;
  }

  #drop(session: PairingSession): void {
    this.#byId.delete(session.pairingId);
    this.#byCode.delete(session.code);
  }

  #sweep(): void {
    const cutoff = this.#now() - CONSTANTS.PAIRING_TTL_MS;
    for (const session of [...this.#byId.values()]) {
      if (session.createdAt < cutoff) this.#drop(session);
    }
  }

  get size(): number {
    return this.#byId.size;
  }

  destroy(): void {
    this.#byId.clear();
    this.#byCode.clear();
  }
}

// ── Certificate + login proof verification ─────────────────────────────
//
// Both signatures use ECDSA P-256 / SHA-256 with the raw r||s (IEEE P1363)
// 64-byte format that Web Crypto produces and consumes — base64url on the
// wire. No DER anywhere.

export type CertFields = {
  readonly v: number;
  readonly userId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly encPub: string;
  readonly sigPub: string;
  readonly iat: number;
  readonly exp: number;
};

export type CertCheck =
  | { readonly ok: true; readonly fields: CertFields }
  | { readonly ok: false; readonly reason: 'parse' | 'fields' | 'window' };

// The approver's client picks iat; the server only trusts the 30d window
// shape (29d..31d) and that exp is in the future — clock skew on iat is
// tolerated within a day because exp is what actually gates logins.
export function checkCert(
  cert: string,
  expected: { userId: string; deviceId: string; encPub: string; sigPub: string },
  now: number = Date.now(),
): CertCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cert);
  } catch {
    return { ok: false, reason: 'parse' };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, reason: 'parse' };
  }
  const p = parsed as Record<string, unknown>;
  if (
    p['v'] !== 1 ||
    typeof p['userId'] !== 'string' ||
    typeof p['deviceId'] !== 'string' ||
    typeof p['name'] !== 'string' ||
    typeof p['encPub'] !== 'string' ||
    typeof p['sigPub'] !== 'string' ||
    typeof p['iat'] !== 'number' ||
    typeof p['exp'] !== 'number'
  ) {
    return { ok: false, reason: 'fields' };
  }
  if (
    p['userId'] !== expected.userId ||
    p['deviceId'] !== expected.deviceId ||
    p['encPub'] !== expected.encPub ||
    p['sigPub'] !== expected.sigPub
  ) {
    return { ok: false, reason: 'fields' };
  }
  const lifetime = p['exp'] - p['iat'];
  const minLifetime = CONSTANTS.DEVICE_CERT_LIFETIME_MS - 24 * 60 * 60 * 1000;
  const maxLifetime = CONSTANTS.DEVICE_CERT_LIFETIME_MS + 24 * 60 * 60 * 1000;
  if (lifetime < minLifetime || lifetime > maxLifetime) {
    return { ok: false, reason: 'window' };
  }
  if (p['exp'] <= now) {
    return { ok: false, reason: 'window' };
  }
  return {
    ok: true,
    fields: {
      v: 1,
      userId: p['userId'],
      deviceId: p['deviceId'],
      name: p['name'],
      encPub: p['encPub'],
      sigPub: p['sigPub'],
      iat: p['iat'],
      exp: p['exp'],
    },
  };
}

export function loginMessage(deviceId: string, ts: number): string {
  return `sk-device-login:v1:${deviceId}:${ts}`;
}

async function importEcdsaPublicKey(base64Key: string): Promise<CryptoKey> {
  // Accept raw (65-byte uncompressed) or SPKI base64 — clients on both
  // platforms produce raw; tests may supply SPKI.
  const raw = Buffer.from(base64Key, 'base64');
  const spki = new Uint8Array(raw.length === 65 ? wrapSpki(raw) : raw);
  return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'verify',
  ]);
}

// Uncompressed P-256 point → SPKI DER (SEQUENCE { SEQUENCE { OID ecPublicKey,
// OID prime256v1 }, BIT STRING { 0x00 || point } }).
function wrapSpki(point: Buffer): Buffer {
  const oidEc = Buffer.from('06072a8648ce3d0201', 'hex');
  const oidP256 = Buffer.from('06082a8648ce3d030107', 'hex');
  const algId = Buffer.concat([Buffer.from('3013', 'hex'), oidEc, oidP256]);
  const bitString = Buffer.concat([Buffer.from([0x00]), point]);
  const bitHeader = Buffer.from([0x03, bitString.length]);
  const seqBody = Buffer.concat([algId, bitHeader, bitString]);
  return Buffer.concat([Buffer.from([0x30, seqBody.length]), seqBody]);
}

export async function verifyEcdsaSig(
  publicKeyB64: string,
  message: string,
  sigB64: string,
): Promise<boolean> {
  try {
    const key = await importEcdsaPublicKey(publicKeyB64);
    const sig = new Uint8Array(Buffer.from(sigB64, 'base64url'));
    if (sig.length !== 64) return false;
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sig,
      new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}

// Constant-time compare for short secrets (pairing codes arrive pre-hash
// free; this guards the rare direct comparison paths).
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
