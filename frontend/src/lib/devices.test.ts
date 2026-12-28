import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearLinkedDevice, linkedDeviceId, loadLinkedDevice, saveLinkedDevice } from './device-id';
import { buildDeviceLoginPayload, DEVICE_LOGIN_MESSAGES, DevicesController } from './devices';
import { generateKeyPair } from './e2ee';
import { type KeySyncExport, openKeySync, sealKeySync } from './key-sync';

// node --test has no localStorage; a Map-backed shim backs device-id.
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value);
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
};

type Emitted = { readonly event: string; readonly payload: Record<string, unknown> };

const NOW = 1_700_000_000_000;

function makeKeySyncExport(): Promise<KeySyncExport> {
  return (async () => {
    const identity = await generateKeyPair();
    return {
      v: 1,
      identity: {
        publicKey: await crypto.subtle.exportKey('jwk', identity.publicKey),
        privateKey: await crypto.subtle.exportKey('jwk', identity.privateKey),
      },
      peers: [{ peer: 'bob', publicKey: 'cHVibGlj', sharedKey: 'c2hhcmVk' }],
    } satisfies KeySyncExport;
  })();
}

function makeHarness() {
  const emitted: Emitted[] = [];
  const imported: KeySyncExport[] = [];
  const loginErrors: string[] = [];
  const controller = new DevicesController({
    emit: (event, payload) => {
      emitted.push({ event, payload });
    },
    exportKeySync: async () => JSON.stringify(await makeKeySyncExport()),
    importKeySync: async (state) => {
      imported.push(state);
    },
    getUserId: () => 'user_123',
    now: () => NOW,
    onLoginError: (reason) => {
      loginErrors.push(reason);
    },
  });
  return { controller, emitted, imported, loginErrors };
}

function urlToB64(url: string): string {
  return url.replace(/-/g, '+').replace(/_/g, '/');
}

async function importRawEcdsa(b64: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'verify',
  ]);
}

async function generateEcdh(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  let binary = '';
  for (const byte of new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) {
    binary += String.fromCharCode(byte);
  }
  return { pub: btoa(binary), priv: kp.privateKey };
}

async function generateEcdsa(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  let binary = '';
  for (const byte of new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) {
    binary += String.fromCharCode(byte);
  }
  return { pub: btoa(binary), priv: kp.privateKey };
}

// ── device registry ────────────────────────────────────────────────────

test('device list updates the view; revoke marks the row and drops the record', () => {
  const { controller, emitted } = makeHarness();
  controller.refresh();
  assert.equal(emitted[0]?.event, 'device:list');

  controller.handleList({
    devices: [
      {
        deviceId: 'dev_self',
        name: 'Web browser',
        kind: 'self',
        createdAt: 1,
        lastSeenAt: 2,
        expiresAt: null,
        revoked: false,
        pushEnabled: false,
        tokenSet: false,
        connected: true,
      },
      {
        deviceId: 'dev_linked',
        name: 'Phone',
        kind: 'linked',
        createdAt: 1,
        lastSeenAt: 2,
        expiresAt: NOW + 1000,
        revoked: false,
        pushEnabled: false,
        tokenSet: true,
        connected: false,
      },
    ],
  });
  assert.equal(controller.getView().devices.length, 2);

  // A linked record addressed by the revoked row must be dropped.
  saveLinkedDevice({
    deviceId: 'dev_linked',
    username: 'alice',
    cert: '{}',
    sigPrivJwk: { kty: 'EC', crv: 'P-256', d: 'x', x: 'y' },
  });
  controller.handleRevoked({ deviceId: 'dev_linked' });
  const row = controller.getView().devices.find((d) => d.deviceId === 'dev_linked');
  assert.equal(row?.revoked, true);
  assert.equal(row?.connected, false);
  assert.equal(loadLinkedDevice(), null);
  controller.revoke('dev_self');
  assert.deepEqual(emitted.at(-1), { event: 'device:revoke', payload: { deviceId: 'dev_self' } });
});

// ── primary role ───────────────────────────────────────────────────────

test('full primary flow: create → request → approve carries a verifiable cert and sealed key sync', async () => {
  const { controller, emitted } = makeHarness();
  clearLinkedDevice();

  await controller.startLink('Approver');
  const create = emitted.find((e) => e.event === 'device:pair:create');
  assert.ok(create);
  const signPub = String(create.payload['signPub']);
  const signPubRaw = Uint8Array.from(atob(signPub), (c) => c.charCodeAt(0));
  assert.equal(signPubRaw.length, 65);

  controller.handleCreated({ pairingId: 'p1', code: 'ABCD2345', expiresAt: NOW + 600_000 });
  const pairing = controller.getView().pairing;
  assert.equal(pairing?.code, 'ABCD2345');
  assert.equal(pairing?.deviceName, null);

  // A request for a different pairing id is ignored.
  controller.handleRequest({
    pairingId: 'other',
    name: 'Stranger',
    encPub: 'x',
    sigPub: 'y',
  });
  assert.equal(controller.getView().pairing?.deviceName, null);

  const secondary = await generateEcdh();
  const secondarySig = await generateEcdsa();
  controller.handleRequest({
    pairingId: 'p1',
    name: 'Laptop',
    encPub: secondary.pub,
    sigPub: secondarySig.pub,
  });
  assert.equal(controller.getView().pairing?.deviceName, 'Laptop');

  await controller.approve();
  const approve = emitted.find((e) => e.event === 'device:pair:approve');
  assert.ok(approve);
  assert.equal(approve.payload['pairingId'], 'p1');

  // Cert: exact fields, backend formula for deviceId, 30d window.
  const cert = String(approve.payload['cert']);
  const parsed = JSON.parse(cert) as Record<string, unknown>;
  assert.equal(parsed['v'], 1);
  assert.equal(parsed['userId'], 'user_123');
  assert.equal(parsed['deviceId'], await linkedDeviceId(secondary.pub));
  assert.equal(parsed['name'], 'Laptop');
  assert.equal(parsed['encPub'], secondary.pub);
  assert.equal(parsed['sigPub'], secondarySig.pub);
  assert.equal(Number(parsed['exp']) - Number(parsed['iat']), 30 * 24 * 60 * 60 * 1000);

  // Signature verifies against the signPub captured at pair:create.
  const sigB64 = urlToB64(String(approve.payload['sig']));
  const sigBytes = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
  assert.equal(sigBytes.length, 64);
  const verifyKey = await importRawEcdsa(signPub);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    sigBytes,
    new TextEncoder().encode(cert),
  );
  assert.equal(ok, true);

  // Key-sync blob opens with the secondary's private key and is intact.
  const opened = await openKeySync(
    String(approve.payload['ciphertext']),
    String(approve.payload['iv']),
    secondary.priv,
  );
  const state = JSON.parse(opened) as KeySyncExport;
  assert.equal(state.v, 1);
  assert.equal(state.peers[0]?.peer, 'bob');

  controller.handleApproved({ pairingId: 'p1' });
  assert.equal(controller.getView().pairing, null);
});

test('approve before the request arrives emits nothing', async () => {
  const { controller, emitted } = makeHarness();
  await controller.startLink('Approver');
  controller.handleCreated({ pairingId: 'p2', code: 'CCCC2345', expiresAt: NOW });
  await controller.approve();
  assert.equal(emitted.filter((e) => e.event === 'device:pair:approve').length, 0);
});

test('deny emits and clears the session', async () => {
  const { controller, emitted } = makeHarness();
  await controller.startLink('Approver');
  controller.handleCreated({ pairingId: 'p3', code: 'DDDD2345', expiresAt: NOW });
  controller.deny();
  assert.deepEqual(emitted.at(-1), {
    event: 'device:pair:deny',
    payload: { pairingId: 'p3' },
  });
  controller.handleDenied({ pairingId: 'p3' });
  assert.equal(controller.getView().pairing, null);
});

test('handleCreated without a started session is ignored', async () => {
  const { controller } = makeHarness();
  controller.handleCreated({ pairingId: 'p4', code: 'EEEE2345', expiresAt: NOW });
  assert.equal(controller.getView().pairing, null);
});

// ── secondary role ─────────────────────────────────────────────────────

async function acceptPairing(controller: DevicesController, emitted: Emitted[]) {
  await controller.enterCode('abcd2345', 'Web browser');
  const accept = emitted.find((e) => e.event === 'device:pair:accept');
  assert.ok(accept);
  const encPub = String(accept.payload['encPub']);
  const sigPub = String(accept.payload['sigPub']);
  assert.equal(Uint8Array.from(atob(encPub), (c) => c.charCodeAt(0)).length, 65);
  controller.handleAccepted({ pairingId: 's1' });
  return { encPub, sigPub };
}

test('full secondary flow: accept → poll → approved imports keys, saves the record, logs in', async () => {
  const { controller, emitted, imported } = makeHarness();
  clearLinkedDevice();

  const { encPub, sigPub } = await acceptPairing(controller, emitted);
  assert.equal(controller.getView().linking?.phase, 'waiting');

  controller.pollStatus();
  assert.deepEqual(emitted.at(-1), {
    event: 'device:pair:status',
    payload: { pairingId: 's1' },
  });

  // Still pending → no state change.
  await controller.handleStatus({ state: 'pending' });
  assert.equal(controller.getView().linking?.phase, 'waiting');

  // Approved: the primary sealed the export to OUR encPub.
  const exportJson = JSON.stringify(await makeKeySyncExport());
  const keyBlob = await sealKeySync(exportJson, encPub);
  const deviceId = await linkedDeviceId(encPub);
  await controller.handleStatus({
    state: 'approved',
    username: 'alice',
    deviceId,
    cert: '{"v":1}',
    keyBlob,
  });

  // Imported exactly once, record persisted, device:login emitted.
  assert.equal(imported.length, 1);
  assert.equal(imported[0]?.v, 1);
  const record = loadLinkedDevice();
  assert.equal(record?.deviceId, deviceId);
  assert.equal(record?.username, 'alice');
  assert.equal(record?.cert, '{"v":1}');

  const login = emitted.find((e) => e.event === 'device:login');
  assert.ok(login);
  assert.equal(login.payload['deviceId'], deviceId);
  assert.equal(login.payload['ts'], NOW);
  const sigB64 = urlToB64(String(login.payload['sig']));
  const sigBytes = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
  assert.equal(sigBytes.length, 64);
  const verifyKey = await importRawEcdsa(sigPub);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    sigBytes,
    new TextEncoder().encode(`sk-device-login:v1:${deviceId}:${NOW}`),
  );
  assert.equal(ok, true);

  // A repeated approved status must not re-import or re-login.
  await controller.handleStatus({
    state: 'approved',
    username: 'alice',
    deviceId,
    cert: '{"v":1}',
    keyBlob,
  });
  assert.equal(imported.length, 1);
  assert.equal(emitted.filter((e) => e.event === 'device:login').length, 1);

  controller.handleLoginSuccess({ userId: 'user_123', username: 'alice', deviceId });
  assert.equal(controller.getView().linking?.phase, 'linked');
  // Success refreshes the device list.
  assert.equal(emitted.at(-1)?.event, 'device:list');

  clearLinkedDevice();
});

test('polling stops once the key material has been imported', async () => {
  const { controller, emitted } = makeHarness();
  clearLinkedDevice();
  await acceptPairing(controller, emitted);
  const exportJson = JSON.stringify(await makeKeySyncExport());
  const accept = emitted.find((e) => e.event === 'device:pair:accept');
  const keyBlob = await sealKeySync(exportJson, String(accept?.payload['encPub']));
  await controller.handleStatus({
    state: 'approved',
    username: 'alice',
    deviceId: 'dev_x',
    cert: '{}',
    keyBlob,
  });
  const before = emitted.length;
  controller.pollStatus();
  assert.equal(emitted.length, before);
  clearLinkedDevice();
});

test('denied and expired statuses terminate the flow', async () => {
  const { controller, emitted } = makeHarness();
  await acceptPairing(controller, emitted);
  await controller.handleStatus({ state: 'denied' });
  assert.equal(controller.getView().linking?.phase, 'denied');

  await acceptPairing(controller, emitted);
  await controller.handleStatus({ state: 'expired' });
  assert.equal(controller.getView().linking?.phase, 'expired');
});

test('terminal login errors clear the linked record and surface the message', async () => {
  const { controller, emitted, loginErrors } = makeHarness();
  await acceptPairing(controller, emitted);
  saveLinkedDevice({
    deviceId: 'dev_linked',
    username: 'alice',
    cert: '{}',
    sigPrivJwk: { kty: 'EC', crv: 'P-256', d: 'x', x: 'y' },
  });
  controller.handleLoginError({ reason: 'revoked' });
  assert.equal(loadLinkedDevice(), null);
  assert.equal(controller.getView().linking?.phase, 'error');
  assert.equal(
    controller.getView().linking?.message,
    'This device was revoked or has expired. Link it again.',
  );
  assert.deepEqual(loginErrors, ['revoked']);
});

test('a server error during pairing fails the flow instead of polling to TTL', async () => {
  const { controller, emitted } = makeHarness();
  await controller.enterCode('abcd2345', 'Web browser');
  controller.handleAccepted({ pairingId: 's1' });
  assert.equal(controller.getView().linking?.phase, 'waiting');

  // Invalid code / device cap / rate limit arrive as a generic ERROR.
  controller.handleError('Invalid or expired pairing code');
  assert.equal(controller.getView().linking?.phase, 'error');
  assert.equal(controller.getView().linking?.message, 'Invalid or expired pairing code');
  assert.equal(controller.getView().pairing, null);

  // The failed flow must stop polling: no device:pair:status after the error.
  const before = emitted.length;
  controller.pollStatus();
  assert.equal(emitted.length, before);
});

test('server errors outside a pairing flow are ignored by the panel', () => {
  const { controller } = makeHarness();
  controller.handleError('Rate limit exceeded');
  assert.equal(controller.getView().linking, null);
  assert.equal(controller.getView().pairing, null);
});

test('login errors outside a pairing flow only reach the error callback', () => {
  const { controller, loginErrors } = makeHarness();
  controller.handleLoginError({ reason: 'rate_limited' });
  assert.equal(controller.getView().linking, null);
  assert.deepEqual(loginErrors, ['rate_limited']);
  assert.equal(DEVICE_LOGIN_MESSAGES.rate_limited.includes('Too many attempts'), true);
});

// ── boot path ──────────────────────────────────────────────────────────

test('buildDeviceLoginPayload signs the persisted record', async () => {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const sigPrivJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const sigPubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const record = {
    deviceId: 'dev_boot',
    username: 'alice',
    cert: '{}',
    sigPrivJwk,
  };
  const payload = await buildDeviceLoginPayload(record, 42);
  assert.equal(payload.deviceId, 'dev_boot');
  assert.equal(payload.ts, 42);

  const verifyKey = await crypto.subtle.importKey(
    'jwk',
    sigPubJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const sigBytes = Uint8Array.from(atob(urlToB64(payload.sig)), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    sigBytes,
    new TextEncoder().encode('sk-device-login:v1:dev_boot:42'),
  );
  assert.equal(ok, true);
});

test('raw public keys are 65-byte uncompressed points', async () => {
  const { pub } = await generateEcdh();
  const raw = Uint8Array.from(atob(pub), (c) => c.charCodeAt(0));
  assert.equal(raw.length, 65);
  assert.equal(raw[0], 0x04);
});

test('pairing and device:login work when crypto.subtle is the insecure fallback', async () => {
  // Plain-HTTP browsers only have the @noble fallback: every ECDSA call in
  // the pairing + linked-login path must succeed through it, and its
  // signatures must verify against native WebCrypto (what the server runs).
  const { fallbackSubtle } = await import('./insecure-crypto');
  const nativeSubtle = crypto.subtle;
  const ownDescriptor = Object.getOwnPropertyDescriptor(crypto, 'subtle');
  Object.defineProperty(crypto, 'subtle', {
    value: fallbackSubtle,
    configurable: true,
    writable: true,
  });
  try {
    const { controller, emitted } = makeHarness();
    clearLinkedDevice();

    // Primary: create → request → approve (ECDSA cert signature).
    await controller.startLink('Approver');
    const create = emitted.find((e) => e.event === 'device:pair:create');
    assert.ok(create);
    const signPub = String(create.payload['signPub']);
    controller.handleCreated({ pairingId: 'p1', code: 'ABCD2345', expiresAt: NOW + 600_000 });
    const secondary = await generateEcdh();
    const secondarySig = await generateEcdsa();
    controller.handleRequest({
      pairingId: 'p1',
      name: 'Laptop',
      encPub: secondary.pub,
      sigPub: secondarySig.pub,
    });
    await controller.approve();
    const approve = emitted.find((e) => e.event === 'device:pair:approve');
    assert.ok(approve);

    // Verify the cert signature with NATIVE subtle (server-side equivalent).
    const sigB64 = urlToB64(String(approve.payload['sig']));
    const sigBytes = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
    const cert = String(approve.payload['cert']);
    const verifyKey = await nativeSubtle.importKey(
      'raw',
      Uint8Array.from(atob(signPub), (c) => c.charCodeAt(0)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    assert.equal(
      await nativeSubtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        verifyKey,
        sigBytes,
        new TextEncoder().encode(cert),
      ),
      true,
    );

    // Secondary: enterCode → approved → signed device:login, also native-verified.
    const { sigPub } = await acceptPairing(controller, emitted);
    const acceptEncPub = String(
      emitted.find((e) => e.event === 'device:pair:accept')?.payload?.['encPub'],
    );
    const exportJson = JSON.stringify(await makeKeySyncExport());
    const keyBlob = await sealKeySync(exportJson, acceptEncPub);
    const deviceId = await linkedDeviceId(acceptEncPub);
    await controller.handleStatus({
      state: 'approved',
      username: 'alice',
      deviceId,
      cert: '{"v":1}',
      keyBlob,
    });
    const login = emitted.find((e) => e.event === 'device:login');
    assert.ok(login);
    const loginSig = Uint8Array.from(atob(urlToB64(String(login.payload['sig']))), (c) =>
      c.charCodeAt(0),
    );
    const loginVerifyKey = await nativeSubtle.importKey(
      'raw',
      Uint8Array.from(atob(sigPub), (c) => c.charCodeAt(0)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    assert.equal(
      await nativeSubtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        loginVerifyKey,
        loginSig,
        new TextEncoder().encode(`sk-device-login:v1:${deviceId}:${NOW}`),
      ),
      true,
    );
    clearLinkedDevice();
  } finally {
    if (ownDescriptor === undefined) {
      delete (crypto as { subtle?: unknown }).subtle;
    } else {
      Object.defineProperty(crypto, 'subtle', ownDescriptor);
    }
  }
});
