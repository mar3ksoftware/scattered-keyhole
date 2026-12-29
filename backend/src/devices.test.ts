import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  checkCert,
  DeviceStore,
  linkedDeviceId,
  loginMessage,
  PairingBoard,
  verifyEcdsaSig,
} from './devices';
import { CONSTANTS, UserId } from './types';

const dbs: Database[] = [];
const boards: PairingBoard[] = [];

function makeStore(): DeviceStore {
  const db = new Database(':memory:');
  dbs.push(db);
  return new DeviceStore(db);
}

function makeBoard(now: () => number = Date.now): PairingBoard {
  const board = new PairingBoard(now);
  boards.push(board);
  return board;
}

function seedLinked(store: DeviceStore, userId: string, encPub: string): string {
  const deviceId = linkedDeviceId(encPub);
  const result = store.insertLinked({
    userId,
    username: `user_${userId}`,
    deviceId,
    name: 'Linked laptop',
    encPub,
    sigPub: `sig_${encPub}`,
    cert: '{"v":1}',
    certSig: 'c-signature',
    expiresAt: Date.now() + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
  });
  expect(result).toBe('ok');
  return deviceId;
}

afterEach(() => {
  for (const db of dbs) db.close();
  dbs.length = 0;
  for (const board of boards) board.destroy();
  boards.length = 0;
});

describe('DeviceStore', () => {
  test('upsertSelf creates then touches the self row without clobbering name', () => {
    const store = makeStore();
    store.upsertSelf('u1', 'alice', 'dev_phone', 'Phone');
    const first = store.get('u1', 'dev_phone');
    expect(first?.kind).toBe('self');
    expect(first?.name).toBe('Phone');

    store.upsertSelf('u1', 'alice', 'dev_phone', '');
    const second = store.get('u1', 'dev_phone');
    expect(second?.name).toBe('Phone'); // empty name never wipes a good one
    expect(second?.lastSeenAt).toBeGreaterThanOrEqual(first?.lastSeenAt ?? 0);
  });

  test('self rows are uncapped; linked rows cap at MAX_LINKED_DEVICES active', () => {
    const store = makeStore();
    for (let i = 0; i < 6; i += 1) {
      store.upsertSelf('u1', 'alice', `dev_self_${i}`);
    }
    expect(store.list('u1').filter((r) => r.kind === 'self')).toHaveLength(6);

    const ids: string[] = [];
    for (let i = 0; i < CONSTANTS.MAX_LINKED_DEVICES; i += 1) {
      ids.push(seedLinked(store, 'u1', `enc_pub_${i}`));
    }
    expect(store.countActiveLinked('u1')).toBe(CONSTANTS.MAX_LINKED_DEVICES);
    expect(
      store.insertLinked({
        userId: 'u1',
        username: 'alice',
        deviceId: linkedDeviceId('enc_pub_overflow'),
        name: 'Overflow',
        encPub: 'enc_pub_overflow',
        sigPub: 'sig',
        cert: 'cert',
        certSig: 'sig',
        expiresAt: Date.now() + 1000,
      }),
    ).toBe('limit');
    expect(store.countActiveLinked('u1')).toBe(CONSTANTS.MAX_LINKED_DEVICES);

    // Revoking one frees a slot; re-pairing the SAME keys revives the same
    // row instead of counting as a new device.
    store.revoke('u1', ids[0] ?? '');
    expect(store.countActiveLinked('u1')).toBe(CONSTANTS.MAX_LINKED_DEVICES - 1);
    expect(
      store.insertLinked({
        userId: 'u1',
        username: 'alice',
        deviceId: linkedDeviceId('enc_pub_0'),
        name: 'Re-paired',
        encPub: 'enc_pub_0',
        sigPub: 'sig',
        cert: 'cert',
        certSig: 'sig',
        expiresAt: Date.now() + 1000,
      }),
    ).toBe('ok');
    // Still capped: the revived row is one of the three, not a fourth.
    expect(store.countActiveLinked('u1')).toBe(CONSTANTS.MAX_LINKED_DEVICES);
  });

  test('list DTO never contains the push token; only tokenSet', () => {
    const store = makeStore();
    store.upsertSelf('u1', 'alice', 'dev_phone');
    store.registerPushToken('u1', 'dev_phone', 'super-secret-token', 'fcm');
    store.setPushEnabled('u1', 'dev_phone', true);

    const [dto] = store.list('u1').map((row) => store.toDto(row, true));
    expect(dto?.tokenSet).toBe(true);
    expect(JSON.stringify(dto)).not.toContain('super-secret-token');
    expect(Object.keys(dto ?? {}).sort()).toEqual(
      [
        'connected',
        'createdAt',
        'deviceId',
        'expiresAt',
        'kind',
        'lastSeenAt',
        'name',
        'pushEnabled',
        'revoked',
        'tokenSet',
      ].sort(),
    );
  });

  test('revoke blocks login, drops token, and pushTargets skips revoked rows', () => {
    const store = makeStore();
    const deviceId = seedLinked(store, 'u1', 'enc_pub_x');
    store.registerPushToken('u1', deviceId, 'tok_x', 'fcm');
    store.setPushEnabled('u1', deviceId, true);
    expect(store.pushTargets('u1')).toHaveLength(1);

    store.revoke('u1', deviceId);
    expect(store.pushTargets('u1')).toHaveLength(0);
    const row = store.get('u1', deviceId);
    expect(row?.revoked).toBe(true);
    expect(row?.pushToken).toBeNull();
    expect(store.getByDeviceIdForLogin(deviceId)?.revoked).toBe(true);
    expect(store.revoke('u1', 'dev_missing')).toBeUndefined();
  });

  test('device:login lookup only matches rows with a signing key', () => {
    const store = makeStore();
    store.upsertSelf('u1', 'alice', 'dev_phone');
    expect(store.getByDeviceIdForLogin('dev_phone')).toBeUndefined();
    const linkedId = seedLinked(store, 'u1', 'enc_pub_login');
    expect(store.getByDeviceIdForLogin(linkedId)?.userId).toBe('u1');
    expect(store.getByDeviceIdForLogin('dev_unknown')).toBeUndefined();
  });

  test('linkedDeviceId is deterministic, prefixed and collision-resistant', () => {
    expect(linkedDeviceId('pub_a')).toBe(linkedDeviceId('pub_a'));
    expect(linkedDeviceId('pub_a')).not.toBe(linkedDeviceId('pub_b'));
    expect(linkedDeviceId('pub_a')).toMatch(/^dev_[A-Za-z0-9_-]{22}$/);
  });

  test('expired linked devices stop pushing, re-registering and toggling', () => {
    const db = new Database(':memory:');
    dbs.push(db);
    const store = new DeviceStore(db);
    store.upsertSelf('u1', 'alice', 'dev_self');
    store.registerPushToken('u1', 'dev_self', 'tok_self', 'fcm');
    store.setPushEnabled('u1', 'dev_self', true);

    const expiredId = linkedDeviceId('enc_pub_expired');
    expect(
      store.insertLinked({
        userId: 'u1',
        username: 'alice',
        deviceId: expiredId,
        name: 'Old laptop',
        encPub: 'enc_pub_expired',
        sigPub: 'sig',
        cert: 'cert',
        certSig: 'sig',
        expiresAt: Date.now() - 1000, // cert already expired
      }),
    ).toBe('ok');
    // Every push write path rejects an expired row…
    expect(store.registerPushToken('u1', expiredId, 'tok_dead', 'fcm')).toBe(false);
    expect(store.setPushEnabled('u1', expiredId, true)).toBe(false);

    // …and a legacy row that already carries token+opt-in from before its
    // cert expired is still filtered out at fan-out time.
    db.run(
      'UPDATE devices SET push_token = ?, push_platform = ?, push_enabled = 1 WHERE device_id = ?',
      ['tok_legacy', 'fcm', expiredId],
    );
    expect(store.pushTargets('u1').map((t) => t.deviceId)).toEqual(['dev_self']);

    // A still-valid linked device keeps pushing.
    const freshId = seedLinked(store, 'u1', 'enc_pub_fresh');
    expect(store.registerPushToken('u1', freshId, 'tok_fresh', 'fcm')).toBe(true);
    expect(store.setPushEnabled('u1', freshId, true)).toBe(true);
    expect(
      store
        .pushTargets('u1')
        .map((t) => t.deviceId)
        .sort(),
    ).toEqual(['dev_self', freshId].sort());
  });
});

describe('PairingBoard', () => {
  test('create → accept (single-use code) → approve → status data', () => {
    const board = makeBoard();
    const session = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    expect(session.code).toHaveLength(CONSTANTS.PAIRING_CODE_LENGTH);
    expect(session.code).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789]+$/);

    const accepted = board.acceptByCode(session.code, {
      name: 'Laptop',
      encPub: 'enc_pub_pair',
      sigPub: 'sig_pub_pair',
    });
    expect(accepted?.state).toBe('accepted');
    expect(accepted?.pending?.deviceId).toBe(linkedDeviceId('enc_pub_pair'));

    // Single-use: the code cannot bind a second device.
    const replay = board.acceptByCode(session.code, {
      name: 'Evil',
      encPub: 'enc_pub_evil',
      sigPub: 'sig_evil',
    });
    expect(replay).toBeUndefined();

    const approved = board.markApproved(session.pairingId, {
      cert: '{"v":1}',
      keyBlob: { ciphertext: 'ct', iv: 'iv' },
      deviceId: linkedDeviceId('enc_pub_pair'),
    });
    expect(approved?.state).toBe('approved');
    expect(approved?.approved?.cert).toBe('{"v":1}');
  });

  test('wrong or unknown code is rejected; case-insensitive on the exact code', () => {
    const board = makeBoard();
    const session = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    expect(board.acceptByCode('ZZZZZZZZ', { name: 'x', encPub: 'e', sigPub: 's' })).toBeUndefined();
    const lower = board.acceptByCode(session.code.toLowerCase(), {
      name: 'x',
      encPub: 'e',
      sigPub: 's',
    });
    expect(lower?.pairingId).toBe(session.pairingId);
  });

  test('TTL: pending sessions age out; terminal states stay readable until TTL', () => {
    let clock = 1_000_000;
    const board = makeBoard(() => clock);
    const session = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    expect(board.get(session.pairingId)?.state).toBe('awaiting');

    clock += CONSTANTS.PAIRING_TTL_MS + 1;
    expect(board.get(session.pairingId)).toBeUndefined();
    expect(
      board.acceptByCode(session.code, { name: 'x', encPub: 'e', sigPub: 's' }),
    ).toBeUndefined();

    // Approved session also ages out, but is readable before the deadline.
    const second = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    board.acceptByCode(second.code, { name: 'x', encPub: 'e', sigPub: 's' });
    board.markApproved(second.pairingId, {
      cert: 'c',
      keyBlob: { ciphertext: 'ct', iv: 'iv' },
      deviceId: 'd',
    });
    clock += CONSTANTS.PAIRING_TTL_MS - 1000;
    expect(board.get(second.pairingId)?.state).toBe('approved');
    clock += 2000;
    expect(board.get(second.pairingId)).toBeUndefined();
  });

  test('pendingForApprover returns only accepted sessions for that user', () => {
    const board = makeBoard();
    const mine = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    const theirs = board.create({
      userId: UserId('u2'),
      username: 'bob',
      approverDeviceId: 'dev_bob',
      signPub: 'sign_pub_bob',
    });
    board.acceptByCode(mine.code, { name: 'x', encPub: 'e1', sigPub: 's1' });
    board.acceptByCode(theirs.code, { name: 'y', encPub: 'e2', sigPub: 's2' });

    const pending = board.pendingForApprover('u1');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.pairingId).toBe(mine.pairingId);
  });

  test('deny is one-shot and blocks a later approve', () => {
    const board = makeBoard();
    const session = board.create({
      userId: UserId('u1'),
      username: 'alice',
      approverDeviceId: 'dev_phone',
      signPub: 'sign_pub',
    });
    board.acceptByCode(session.code, { name: 'x', encPub: 'e', sigPub: 's' });
    expect(board.markDenied(session.pairingId)?.state).toBe('denied');
    expect(board.markDenied(session.pairingId)).toBeUndefined();
    expect(
      board.markApproved(session.pairingId, {
        cert: 'c',
        keyBlob: { ciphertext: 'ct', iv: 'iv' },
        deviceId: 'd',
      }),
    ).toBeUndefined();
  });

  test('per-user pending cap evicts the oldest awaiting code, others untouched', () => {
    let now = 1_000_000;
    const board = makeBoard(() => now);
    const make = (user: string) => {
      const s = board.create({
        userId: UserId(user),
        username: user,
        approverDeviceId: `dev_${user}`,
        signPub: `sign_${user}`,
      });
      now += 1; // strictly increasing createdAt for deterministic eviction
      return s;
    };

    const first = make('u1');
    const second = make('u1');
    const third = make('u1');
    const other = make('u2'); // different user is never evicted by u1's cap

    // Fourth create by u1 caps at 3: the oldest (first) goes away.
    const fourth = make('u1');
    expect(board.get(first.pairingId)).toBeUndefined();
    expect(board.get(second.pairingId)).toBeDefined();
    expect(board.get(third.pairingId)).toBeDefined();
    expect(board.get(fourth.pairingId)).toBeDefined();
    expect(board.get(other.pairingId)).toBeDefined();
    // The evicted code no longer binds a device.
    expect(
      board.acceptByCode(first.code, { name: 'x', encPub: 'e', sigPub: 's' }),
    ).toBeUndefined();
    // The newest code still works.
    expect(
      board.acceptByCode(fourth.code, { name: 'y', encPub: 'e2', sigPub: 's2' })?.state,
    ).toBe('accepted');
  });
});

describe('cert + login proof', () => {
  const expected = {
    userId: 'u1',
    deviceId: 'dev_abc',
    encPub: 'enc_pub_abc',
    sigPub: 'sig_pub_abc',
  };
  const now = 1_700_000_000_000;
  const goodCert = JSON.stringify({
    v: 1,
    ...expected,
    name: 'Laptop',
    iat: now - 1000,
    exp: now - 1000 + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
  });

  test('valid cert passes with exact fields', () => {
    const result = checkCert(goodCert, expected, now);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fields.name).toBe('Laptop');
      expect(result.fields.exp).toBe(now - 1000 + CONSTANTS.DEVICE_CERT_LIFETIME_MS);
    }
  });

  test('rejects: bad JSON, wrong version, field mismatch, wrong window, expired', () => {
    expect(checkCert('not json', expected, now)).toEqual({ ok: false, reason: 'parse' });
    expect(checkCert('null', expected, now)).toEqual({ ok: false, reason: 'parse' });

    const wrongVersion = JSON.stringify({ v: 2, ...expected, name: 'n', iat: now, exp: now + 1 });
    expect(checkCert(wrongVersion, expected, now)).toEqual({ ok: false, reason: 'fields' });

    const wrongUser = JSON.stringify({
      v: 1,
      ...expected,
      userId: 'u2',
      name: 'n',
      iat: now,
      exp: now + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
    });
    expect(checkCert(wrongUser, expected, now)).toEqual({ ok: false, reason: 'fields' });

    // Lifetime must be ~30d (±1d): a 1-day cert is rejected.
    const shortLived = JSON.stringify({
      v: 1,
      ...expected,
      name: 'n',
      iat: now,
      exp: now + 86_400_000,
    });
    expect(checkCert(shortLived, expected, now)).toEqual({ ok: false, reason: 'window' });

    const expired = JSON.stringify({
      v: 1,
      ...expected,
      name: 'n',
      iat: now - CONSTANTS.DEVICE_CERT_LIFETIME_MS - 1000,
      exp: now - 1,
    });
    expect(checkCert(expired, expected, now)).toEqual({ ok: false, reason: 'window' });
  });

  test('loginMessage format is stable (cross-platform contract)', () => {
    expect(loginMessage('dev_abc', 1700000000000)).toBe('sk-device-login:v1:dev_abc:1700000000000');
  });

  test('verifyEcdsaSig: real key roundtrip, tampered message and bad sig fail', async () => {
    const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const rawPub = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString(
      'base64',
    );
    const message = loginMessage('dev_abc', 1700000000000);
    const sig = Buffer.from(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        kp.privateKey,
        new TextEncoder().encode(message),
      ),
    ).toString('base64url');

    expect(await verifyEcdsaSig(rawPub, message, sig)).toBe(true);
    expect(await verifyEcdsaSig(rawPub, `${message}x`, sig)).toBe(false);
    // Deterministic tamper: flip one signature byte and re-encode.
    const sigBytes = Buffer.from(sig, 'base64url');
    sigBytes[0] = (sigBytes[0] ?? 0) ^ 0xff;
    const badSig = sigBytes.toString('base64url');
    expect(await verifyEcdsaSig(rawPub, message, badSig)).toBe(false);
    expect(await verifyEcdsaSig(rawPub, message, 'not-base64url!!')).toBe(false);
    expect(await verifyEcdsaSig('bm90IGEga2V5', message, sig)).toBe(false);
  });
});
