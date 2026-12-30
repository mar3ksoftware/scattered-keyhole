import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { Server as Engine } from '@socket.io/bun-engine';
import pino from 'pino';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import { DeviceStore, linkedDeviceId, loginMessage } from './devices';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore } from './group-store';
import { KickVoteStore } from './kick-vote-store';
import { MediaAuth } from './media-auth';
import { MessageStore } from './message-store';
import { NotificationPrefsStore } from './notification-prefs-store';
import { OfflineMessageStore } from './offline-message-store';
import { ProfileStore } from './profile-store';
import { FcmPushProvider, type PushProvider } from './push';
import { RateLimiterRegistry } from './rate-limiter';
import { createServer } from './server';
import { TombstoneStore } from './tombstone-store';
import type {
  ClientToServerEvents,
  DeviceListResultPayload,
  DeviceLoginErrorPayload,
  DeviceLoginSuccessPayload,
  DevicePairAcceptedPayload,
  DevicePairApprovedPayload,
  DevicePairCreatedPayload,
  DevicePairRequestPayload,
  DevicePairStatusResultPayload,
  ErrorPayload,
  GroupInfo,
  PrivateMessage,
  PushResultPayload,
  ServerToClientEvents,
  UserInfo,
} from './types';
import { CONSTANTS, EVENTS } from './types';
import { UserDirectory } from './user-directory';
import { UserRegistry } from './user-registry';

type TestClient = ReturnType<typeof Client>;

function createClient(port: number): TestClient {
  return Client(`http://localhost:${port}`, {
    path: '/socket.io/',
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
    forceNew: true,
  });
}

async function connect(client: TestClient): Promise<void> {
  const promise = new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('connect timeout')), 5000);
    client.once('connect', () => {
      clearTimeout(t);
      resolve();
    });
    client.once('connect_error', (err: Error) => {
      clearTimeout(t);
      reject(err);
    });
  });
  client.connect();
  await promise;
}

function waitEvent<T>(client: TestClient, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`event "${event}" timeout`)), 5000);
    client.once(event, (data: T) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timeout: ${what}`);
    await delay(25);
  }
}

async function joinAs(
  client: TestClient,
  username: string,
  device?: { deviceId: string; name?: string },
): Promise<UserInfo> {
  const usersPromise = waitEvent<readonly UserInfo[]>(client, EVENTS.SERVER.ACTIVE_USERS);
  const groupsPromise = waitEvent<readonly GroupInfo[]>(client, EVENTS.SERVER.ACTIVE_GROUPS);
  client.emit(EVENTS.CLIENT.USER_JOIN, {
    username,
    ...(device !== undefined
      ? { deviceId: device.deviceId, ...(device.name !== undefined ? { name: device.name } : {}) }
      : {}),
  });
  const [users] = await Promise.all([usersPromise, groupsPromise]);
  const self = users.find((u) => u.username === username);
  if (self === undefined) throw new Error(`self "${username}" missing from active users`);
  return self;
}

async function genEcKeys(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('base64');
  return { pub, priv: kp.privateKey };
}

async function signEc(priv: CryptoKey, message: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    priv,
    new TextEncoder().encode(message),
  );
  return Buffer.from(sig).toString('base64url');
}

// ── harnesses ──────────────────────────────────────────────────────────

class RecordingProvider implements PushProvider {
  readonly name = 'recording';
  readonly sends: { token: string; title: string; body: string }[] = [];
  async send(token: string, title: string, body: string): Promise<void> {
    this.sends.push({ token, title, body });
  }
}

type Harness = {
  readonly port: number;
  readonly deviceStore: DeviceStore;
  readonly stop: () => void;
};

function startHarness(provider: PushProvider): Harness {
  const io = new Server<ClientToServerEvents, ServerToClientEvents>();
  const engine = new Engine({ path: '/socket.io/' });
  io.bind(engine);

  const userRegistry = new UserRegistry();
  const rateLimiters = new RateLimiterRegistry();
  const db = new Database(':memory:');
  const accountStore = new AccountStore(db);
  const groupStore = new GroupStore();
  const userDirectory = new UserDirectory(db);
  const kickVoteStore = new KickVoteStore();
  const mediaAuth = new MediaAuth();
  const profileStore = new ProfileStore();
  const dmSettingsStore = new DmSettingsStore();
  const messageStore = new MessageStore(db);
  const offlineMessageStore = new OfflineMessageStore(db);
  const notificationPrefsStore = new NotificationPrefsStore(db);
  const deviceStore = new DeviceStore(db);
  const tombstoneStore = new TombstoneStore();

  createServer(
    io,
    userRegistry,
    rateLimiters,
    accountStore,
    groupStore,
    userDirectory,
    kickVoteStore,
    mediaAuth,
    profileStore,
    dmSettingsStore,
    tombstoneStore,
    messageStore,
    offlineMessageStore,
    null,
    null,
    notificationPrefsStore,
    new GroupInviteStore(),
    new AbuseReportStore(db),
    pino({ level: 'silent' }),
    undefined,
    deviceStore,
    provider,
  );

  const handler = engine.handler();
  const bunServer = Bun.serve({
    port: 0,
    idleTimeout: 30,
    fetch: handler.fetch,
    websocket: handler.websocket,
  });
  const port = bunServer.port;
  if (port === undefined) throw new Error('no port assigned');

  return {
    port,
    deviceStore,
    stop: () => {
      io.close();
      bunServer.stop();
      userRegistry.destroy();
      kickVoteStore.destroy();
      mediaAuth.destroy();
      profileStore.destroy();
      dmSettingsStore.destroy();
      rateLimiters.destroy();
      accountStore.destroy();
      groupStore.destroy();
    },
  };
}

// Harness A: pairing lifecycle / replay / deny / single-use.
// Harness B: pairing rejections + device cap.
// Harness C: revoke + zero-content gate + push decision table (FCM sink).
// Harness D: pre-login rate limit (its own join-limiter budget).
const providerAB = new RecordingProvider();
const harnessA = startHarness(providerAB);
const harnessB = startHarness(new RecordingProvider());
const harnessD = startHarness(new RecordingProvider());

// FCM sink harness: real FcmPushProvider with an injected fetch that records
// the exact HTTP requests — this is where the zero-content gate bites.
type Sink = {
  readonly requests: { url: string; body: string }[];
  readonly sends: () => { url: string; body: string }[];
};
let harnessC: Harness;
let sink: Sink;

beforeAll(async () => {
  const kp = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString(
    'base64',
  );
  const requests: { url: string; body: string }[] = [];
  const sinkProvider = new FcmPushProvider({
    projectId: 'sink-proj',
    clientEmail: 'sa@sink-proj.iam.gserviceaccount.com',
    privateKey: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----`,
    endpoint: 'https://fcm.sink.test',
    fetchImpl: async (url, init) => {
      requests.push({ url, body: String(init?.body ?? '') });
      if (url.endsWith('/token')) {
        return new Response(JSON.stringify({ access_token: 'sink-atk', expires_in: 3600 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ name: 'projects/sink-proj/messages/1' }), {
        status: 200,
      });
    },
    logger: pino({ level: 'silent' }),
  });
  sink = {
    requests,
    sends: () => requests.filter((r) => r.url.includes('messages:send')),
  };
  harnessC = startHarness(sinkProvider);
});

const clients: TestClient[] = [];

function tracked(port: number): TestClient {
  const c = createClient(port);
  clients.push(c);
  return c;
}

afterAll(() => {
  harnessA.stop();
  harnessB.stop();
  harnessC.stop();
  harnessD.stop();
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
});

// ── device registry (wire) ─────────────────────────────────────────────

describe('device registry', () => {
  test('auth with deviceId upserts a self row; device:list shape never leaks tokens', async () => {
    const a = tracked(harnessA.port);
    await connect(a);
    const self = await joinAs(a, 'devlist_user', { deviceId: 'dev_list_1', name: 'My phone' });

    // Register a push token, then list: tokenSet true but no token value.
    const pushP = waitEvent<PushResultPayload>(a, EVENTS.SERVER.PUSH_RESULT);
    a.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok-list-secret', platform: 'fcm' });
    expect((await pushP).ok).toBe(true);

    const listP = waitEvent<DeviceListResultPayload>(a, EVENTS.SERVER.DEVICE_LIST_RESULT);
    a.emit(EVENTS.CLIENT.DEVICE_LIST);
    const list = await listP;

    expect(list.devices).toHaveLength(1);
    const [device] = list.devices;
    expect(device?.deviceId).toBe('dev_list_1');
    expect(device?.kind).toBe('self');
    expect(device?.name).toBe('My phone');
    expect(device?.connected).toBe(true);
    expect(device?.tokenSet).toBe(true);
    expect(device?.pushEnabled).toBe(false);
    expect(JSON.stringify(list)).not.toContain('tok-list-secret');

    // The row exists server-side too.
    const rows = harnessA.deviceStore.list(String(self.userId));
    expect(rows.some((r) => r.deviceId === 'dev_list_1' && r.kind === 'self')).toBe(true);
    a.disconnect();
  });
});

// ── pairing lifecycle ──────────────────────────────────────────────────

async function startPairing(
  port: number,
  approver: TestClient,
  approverSignPub: string,
  secondaryFields: { name: string; encPub: string; sigPub: string },
): Promise<{
  created: DevicePairCreatedPayload;
  secondary: TestClient;
  requestP: Promise<DevicePairRequestPayload>;
}> {
  const createdP = waitEvent<DevicePairCreatedPayload>(approver, EVENTS.SERVER.DEVICE_PAIR_CREATED);
  approver.emit(EVENTS.CLIENT.DEVICE_PAIR_CREATE, { name: 'Approver', signPub: approverSignPub });
  const created = await createdP;

  const secondary = tracked(port);
  await connect(secondary);
  const requestP = waitEvent<DevicePairRequestPayload>(approver, EVENTS.SERVER.DEVICE_PAIR_REQUEST);
  const acceptedP = waitEvent<DevicePairAcceptedPayload>(
    secondary,
    EVENTS.SERVER.DEVICE_PAIR_ACCEPTED,
  );
  secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, { code: created.code, ...secondaryFields });
  const accepted = await acceptedP;
  expect(accepted.pairingId).toBe(created.pairingId);
  return { created, secondary, requestP };
}

describe('pairing lifecycle', () => {
  test('create → accept → request → approve → status → device:login → DM fan-out', async () => {
    const approver = tracked(harnessA.port);
    await connect(approver);
    const self = await joinAs(approver, 'pairalice', {
      deviceId: 'dev_approver',
      name: 'Approver phone',
    });

    const { pub: approverSignPub, priv: approverSignPriv } = await genEcKeys();
    const { pub: secEncPub } = await genEcKeys();
    const { pub: secSigPub, priv: secSigPriv } = await genEcKeys();

    const { created, secondary, requestP } = await startPairing(
      harnessA.port,
      approver,
      approverSignPub,
      {
        name: 'Laptop',
        encPub: secEncPub,
        sigPub: secSigPub,
      },
    );
    const request = await requestP;
    expect(request.name).toBe('Laptop');
    expect(request.encPub).toBe(secEncPub);

    // Approve: sign the EXACT cert string with the creating device's key.
    const deviceId = linkedDeviceId(secEncPub);
    const iat = Date.now() - 1000;
    const cert = JSON.stringify({
      v: 1,
      userId: String(self.userId),
      deviceId,
      name: 'Laptop',
      encPub: secEncPub,
      sigPub: secSigPub,
      iat,
      exp: iat + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
    });
    const approvedP = waitEvent<DevicePairApprovedPayload>(
      approver,
      EVENTS.SERVER.DEVICE_PAIR_APPROVED,
    );
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
      pairingId: created.pairingId,
      cert,
      sig: await signEc(approverSignPriv, cert),
      ciphertext: 'a2V5YmxvYg==',
      iv: 'aXY=',
    });
    expect((await approvedP).pairingId).toBe(created.pairingId);

    // Secondary polls status → full handoff (username, cert, key blob).
    const statusP = waitEvent<DevicePairStatusResultPayload>(
      secondary,
      EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT,
    );
    secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_STATUS, { pairingId: created.pairingId });
    const status = await statusP;
    expect(status.state).toBe('approved');
    expect(status.username).toBe('pairalice');
    expect(status.deviceId).toBe(deviceId);
    expect(status.cert).toBe(cert);
    expect(status.keyBlob).toEqual({ ciphertext: 'a2V5YmxvYg==', iv: 'aXY=' });

    // Linked device logs in with a signature over the login message.
    const login = tracked(harnessA.port);
    await connect(login);
    const ts = Date.now();
    const loginP = waitEvent<DeviceLoginSuccessPayload>(login, EVENTS.SERVER.DEVICE_LOGIN_SUCCESS);
    login.emit(EVENTS.CLIENT.DEVICE_LOGIN, {
      deviceId,
      ts,
      sig: await signEc(secSigPriv, loginMessage(deviceId, ts)),
    });
    const success = await loginP;
    expect(success.username).toBe('pairalice');
    expect(success.deviceId).toBe(deviceId);

    // Both sessions of the account are live: a DM from a buddy reaches both
    // the original device and the freshly logged-in linked device.
    const buddy = tracked(harnessA.port);
    await connect(buddy);
    await joinAs(buddy, 'pairbuddy');
    const onApprover = waitEvent<PrivateMessage>(approver, EVENTS.SERVER.PRIVATE_MESSAGE);
    const onLinked = waitEvent<PrivateMessage>(login, EVENTS.SERVER.PRIVATE_MESSAGE);
    buddy.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'pairalice',
      ciphertext: 'dm-to-linked',
      iv: 'aXY=',
    });
    const [msgApprover, msgLinked] = await Promise.all([onApprover, onLinked]);
    expect(msgApprover.ciphertext).toBe('dm-to-linked');
    expect(msgLinked.ciphertext).toBe('dm-to-linked');
    expect(approver.connected).toBe(true); // side attach never kicked the anchor

    approver.disconnect();
    login.disconnect();
    buddy.disconnect();
    secondary.disconnect();
  });

  test('pairing request is replayed when the approver reconnects before approving', async () => {
    const approver = tracked(harnessA.port);
    await connect(approver);
    await joinAs(approver, 'pairreplay', { deviceId: 'dev_replay' });

    const { pub: approverSignPub } = await genEcKeys();
    const createdP = waitEvent<DevicePairCreatedPayload>(
      approver,
      EVENTS.SERVER.DEVICE_PAIR_CREATED,
    );
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_CREATE, { name: 'Approver', signPub: approverSignPub });
    const created = await createdP;

    // Approver goes offline BEFORE the secondary accepts.
    approver.disconnect();
    await delay(50);

    const { pub: encPub } = await genEcKeys();
    const { pub: sigPub } = await genEcKeys();
    const secondary = tracked(harnessA.port);
    await connect(secondary);
    const acceptedP = waitEvent<DevicePairAcceptedPayload>(
      secondary,
      EVENTS.SERVER.DEVICE_PAIR_ACCEPTED,
    );
    secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, {
      code: created.code,
      name: 'Replayed laptop',
      encPub,
      sigPub,
    });
    await acceptedP;

    // Reconnect: the pending ask arrives via the auth-time replay.
    const approver2 = tracked(harnessA.port);
    await connect(approver2);
    const requestP = waitEvent<DevicePairRequestPayload>(
      approver2,
      EVENTS.SERVER.DEVICE_PAIR_REQUEST,
    );
    await joinAs(approver2, 'pairreplay', { deviceId: 'dev_replay' });
    const request = await requestP;
    expect(request.pairingId).toBe(created.pairingId);
    expect(request.name).toBe('Replayed laptop');

    approver2.disconnect();
    secondary.disconnect();
  });

  test('deny path: status reads denied, approve afterwards fails', async () => {
    const approver = tracked(harnessA.port);
    await connect(approver);
    await joinAs(approver, 'pairdeny', { deviceId: 'dev_deny' });

    const { pub: approverSignPub } = await genEcKeys();
    const { pub: encPub } = await genEcKeys();
    const { pub: sigPub } = await genEcKeys();
    const { created, secondary, requestP } = await startPairing(
      harnessA.port,
      approver,
      approverSignPub,
      {
        name: 'To deny',
        encPub,
        sigPub,
      },
    );
    await requestP;

    const deniedP = waitEvent<{ pairingId: string }>(approver, EVENTS.SERVER.DEVICE_PAIR_DENIED);
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_DENY, { pairingId: created.pairingId });
    expect((await deniedP).pairingId).toBe(created.pairingId);

    const statusP = waitEvent<DevicePairStatusResultPayload>(
      secondary,
      EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT,
    );
    secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_STATUS, { pairingId: created.pairingId });
    expect((await statusP).state).toBe('denied');

    // A late approve must not resurrect a denied session.
    const errP = waitEvent<{ message: string }>(approver, EVENTS.SERVER.ERROR);
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
      pairingId: created.pairingId,
      cert: '{}',
      sig: 'AA',
      ciphertext: 'x',
      iv: 'aXY=',
    });
    const err = await errP;
    expect(err.message).toContain('not awaiting approval');

    approver.disconnect();
    secondary.disconnect();
  });

  test('pairing code is single-use', async () => {
    const approver = tracked(harnessA.port);
    await connect(approver);
    await joinAs(approver, 'paironce', { deviceId: 'dev_once' });

    const { pub: approverSignPub } = await genEcKeys();
    const { pub: encA } = await genEcKeys();
    const { pub: sigA } = await genEcKeys();
    const { created, secondary, requestP } = await startPairing(
      harnessA.port,
      approver,
      approverSignPub,
      {
        name: 'First',
        encPub: encA,
        sigPub: sigA,
      },
    );
    await requestP;

    // Same code, second device → rejected.
    const { pub: encB } = await genEcKeys();
    const { pub: sigB } = await genEcKeys();
    const second = tracked(harnessA.port);
    await connect(second);
    const errP = waitEvent<{ message: string }>(second, EVENTS.SERVER.ERROR);
    second.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, {
      code: created.code,
      name: 'Second',
      encPub: encB,
      sigPub: sigB,
    });
    const err = await errP;
    expect(err.message).toContain('Invalid or expired pairing code');

    approver.disconnect();
    secondary.disconnect();
    second.disconnect();
  });
});

// ── pairing rejections (harness B) ─────────────────────────────────────

async function approveAttempt(
  port: number,
  username: string,
  deviceIdPrefix: string,
  opts: {
    signWith: CryptoKey;
    createSignPub: string;
    // Applied AFTER signing — simulates a cert swapped in post-signature.
    postSignMutate?: (cert: Record<string, unknown>) => void;
    lifetimeMs?: number;
  },
): Promise<{ approver: TestClient; errP: Promise<{ message: string }> }> {
  const approver = tracked(port);
  await connect(approver);
  const self = await joinAs(approver, username, { deviceId: deviceIdPrefix });

  const createdP = waitEvent<DevicePairCreatedPayload>(approver, EVENTS.SERVER.DEVICE_PAIR_CREATED);
  approver.emit(EVENTS.CLIENT.DEVICE_PAIR_CREATE, {
    name: 'Approver',
    signPub: opts.createSignPub,
  });
  const created = await createdP;

  const { pub: encPub } = await genEcKeys();
  const { pub: sigPub } = await genEcKeys();
  const secondary = tracked(port);
  await connect(secondary);
  const acceptedP = waitEvent<DevicePairAcceptedPayload>(
    secondary,
    EVENTS.SERVER.DEVICE_PAIR_ACCEPTED,
  );
  secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, {
    code: created.code,
    name: 'Target',
    encPub,
    sigPub,
  });
  await acceptedP;

  const iat = Date.now() - 1000;
  const fields: Record<string, unknown> = {
    v: 1,
    userId: String(self.userId),
    deviceId: linkedDeviceId(encPub),
    name: 'Target',
    encPub,
    sigPub,
    iat,
    exp: iat + (opts.lifetimeMs ?? CONSTANTS.DEVICE_CERT_LIFETIME_MS),
  };
  const signedCert = JSON.stringify(fields);
  const sig = await signEc(opts.signWith, signedCert);
  opts.postSignMutate?.(fields);
  const cert = JSON.stringify(fields);
  const errP = waitEvent<{ message: string }>(approver, EVENTS.SERVER.ERROR);
  approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
    pairingId: created.pairingId,
    cert,
    sig,
    ciphertext: 'a2V5YmxvYg==',
    iv: 'aXY=',
  });
  secondary.disconnect();
  return { approver, errP };
}

describe('pairing rejections', () => {
  test('tampered cert fails the signature check', async () => {
    const { pub: realPub, priv: realPriv } = await genEcKeys();
    const { approver, errP } = await approveAttempt(harnessB.port, 'rej_tamper', 'dev_tamper', {
      signWith: realPriv, // the legitimate creating key…
      createSignPub: realPub,
      postSignMutate: (fields) => {
        // …but the bytes are swapped after signing.
        fields['name'] = 'Tampered name';
      },
    });
    const err = await errP;
    expect(err.message).toContain('Invalid approval signature');
    approver.disconnect();
  });

  test('cert signed by the wrong key fails', async () => {
    const { pub: realPub } = await genEcKeys();
    const { priv: wrongPriv } = await genEcKeys();
    const { approver, errP } = await approveAttempt(harnessB.port, 'rej_wrongkey', 'dev_wrongkey', {
      signWith: wrongPriv,
      createSignPub: realPub,
    });
    const err = await errP;
    expect(err.message).toContain('Invalid approval signature');
    approver.disconnect();
  });

  test('cert outside the 30d window is rejected after a valid signature', async () => {
    const { pub: signPub, priv: signPriv } = await genEcKeys();
    const { approver, errP } = await approveAttempt(harnessB.port, 'rej_window', 'dev_window', {
      signWith: signPriv,
      createSignPub: signPub,
      lifetimeMs: 3600_000, // 1h ≪ 30d
    });
    const err = await errP;
    expect(err.message).toContain('Invalid certificate');
    approver.disconnect();
  });

  test('approve for an unknown pairing id fails', async () => {
    const approver = tracked(harnessB.port);
    await connect(approver);
    await joinAs(approver, 'rej_unknown', { deviceId: 'dev_unknown' });
    const errP = waitEvent<{ message: string }>(approver, EVENTS.SERVER.ERROR);
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
      pairingId: 'pair_does_not_exist',
      cert: '{}',
      sig: 'AA',
      ciphertext: 'x',
      iv: 'aXY=',
    });
    const err = await errP;
    expect(err.message).toContain('not found or expired');
    approver.disconnect();
  });

  test('linked device cap: 4th approval is rejected', async () => {
    const approver = tracked(harnessB.port);
    await connect(approver);
    const self = await joinAs(approver, 'capuser', { deviceId: 'dev_cap_owner' });
    const { pub: signPub, priv: signPriv } = await genEcKeys();

    // Three successful pairings.
    for (let i = 0; i < CONSTANTS.MAX_LINKED_DEVICES; i += 1) {
      const createdP = waitEvent<DevicePairCreatedPayload>(
        approver,
        EVENTS.SERVER.DEVICE_PAIR_CREATED,
      );
      approver.emit(EVENTS.CLIENT.DEVICE_PAIR_CREATE, { name: `Approver ${i}`, signPub });
      const created = await createdP;
      const { pub: encPub } = await genEcKeys();
      const { pub: sigPub } = await genEcKeys();
      const secondary = tracked(harnessB.port);
      await connect(secondary);
      const acceptedP = waitEvent<DevicePairAcceptedPayload>(
        secondary,
        EVENTS.SERVER.DEVICE_PAIR_ACCEPTED,
      );
      secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, {
        code: created.code,
        name: `Laptop ${i}`,
        encPub,
        sigPub,
      });
      await acceptedP;
      const iat = Date.now() - 1000;
      const cert = JSON.stringify({
        v: 1,
        userId: String(self.userId),
        deviceId: linkedDeviceId(encPub),
        name: `Laptop ${i}`,
        encPub,
        sigPub,
        iat,
        exp: iat + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
      });
      const approvedP = waitEvent<DevicePairApprovedPayload>(
        approver,
        EVENTS.SERVER.DEVICE_PAIR_APPROVED,
      );
      approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
        pairingId: created.pairingId,
        cert,
        sig: await signEc(signPriv, cert),
        ciphertext: 'a2V5YmxvYg==',
        iv: 'aXY=',
      });
      await approvedP;
      secondary.disconnect();
    }
    expect(harnessB.deviceStore.countActiveLinked(String(self.userId))).toBe(
      CONSTANTS.MAX_LINKED_DEVICES,
    );

    // 4th: accepted on the wire, rejected at approval.
    const createdP = waitEvent<DevicePairCreatedPayload>(
      approver,
      EVENTS.SERVER.DEVICE_PAIR_CREATED,
    );
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_CREATE, { name: 'Approver 4', signPub });
    const created = await createdP;
    const { pub: enc4 } = await genEcKeys();
    const { pub: sig4 } = await genEcKeys();
    const secondary = tracked(harnessB.port);
    await connect(secondary);
    const acceptedP = waitEvent<DevicePairAcceptedPayload>(
      secondary,
      EVENTS.SERVER.DEVICE_PAIR_ACCEPTED,
    );
    secondary.emit(EVENTS.CLIENT.DEVICE_PAIR_ACCEPT, {
      code: created.code,
      name: 'Overflow laptop',
      encPub: enc4,
      sigPub: sig4,
    });
    await acceptedP;
    const iat = Date.now() - 1000;
    const cert = JSON.stringify({
      v: 1,
      userId: String(self.userId),
      deviceId: linkedDeviceId(enc4),
      name: 'Overflow laptop',
      encPub: enc4,
      sigPub: sig4,
      iat,
      exp: iat + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
    });
    const errP = waitEvent<{ message: string }>(approver, EVENTS.SERVER.ERROR);
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
      pairingId: created.pairingId,
      cert,
      sig: await signEc(signPriv, cert),
      ciphertext: 'a2V5YmxvYg==',
      iv: 'aXY=',
    });
    const err = await errP;
    expect(err.message).toContain('Device limit reached');
    expect(harnessB.deviceStore.countActiveLinked(String(self.userId))).toBe(
      CONSTANTS.MAX_LINKED_DEVICES,
    );

    // The pre-flight runs BEFORE markApproved, so the pairing session is
    // still pending: freeing a slot lets the SAME approval succeed instead
    // of stranding the secondary with approved keys but no row (which used
    // to surface as a bogus unknown_device "revoked or expired" on login).
    const linked = harnessB.deviceStore
      .list(String(self.userId))
      .filter((r) => r.kind === 'linked' && !r.revoked);
    expect(linked.length).toBe(CONSTANTS.MAX_LINKED_DEVICES);
    const victim = linked[0];
    if (victim === undefined) {
      throw new Error('expected an active linked row to revoke');
    }
    harnessB.deviceStore.revoke(String(self.userId), victim.deviceId);
    const retryApprovedP = waitEvent<DevicePairApprovedPayload>(
      approver,
      EVENTS.SERVER.DEVICE_PAIR_APPROVED,
    );
    approver.emit(EVENTS.CLIENT.DEVICE_PAIR_APPROVE, {
      pairingId: created.pairingId,
      cert,
      sig: await signEc(signPriv, cert),
      ciphertext: 'a2V5YmxvYg==',
      iv: 'aXY=',
    });
    await retryApprovedP;
    expect(harnessB.deviceStore.countActiveLinked(String(self.userId))).toBe(
      CONSTANTS.MAX_LINKED_DEVICES,
    );

    approver.disconnect();
    secondary.disconnect();
  });
});

// ── revoke (harness C) ─────────────────────────────────────────────────

describe('revoke', () => {
  test('revoke kicks the live linked socket, blocks device:login, shows in list', async () => {
    const owner = tracked(harnessC.port);
    await connect(owner);
    const self = await joinAs(owner, 'revowner', { deviceId: 'dev_rev_owner' });

    // Seed a linked device directly (keys are generated here).
    const { pub: encPub, priv: encPriv } = await genEcKeys();
    const { pub: sigPub, priv: sigPriv } = await genEcKeys();
    const deviceId = linkedDeviceId(encPub);
    const inserted = harnessC.deviceStore.insertLinked({
      userId: String(self.userId),
      username: 'revowner',
      deviceId,
      name: 'Doomed laptop',
      encPub,
      sigPub,
      cert: '{}',
      certSig: 'x',
      expiresAt: Date.now() + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
    });
    expect(inserted).toBe('ok');
    harnessC.deviceStore.registerPushToken(String(self.userId), deviceId, 'tok_rev', 'fcm');
    harnessC.deviceStore.setPushEnabled(String(self.userId), deviceId, true);

    // Linked device logs in and stays connected.
    const linked = tracked(harnessC.port);
    await connect(linked);
    const ts = Date.now();
    const loginP = waitEvent<DeviceLoginSuccessPayload>(linked, EVENTS.SERVER.DEVICE_LOGIN_SUCCESS);
    linked.emit(EVENTS.CLIENT.DEVICE_LOGIN, {
      deviceId,
      ts,
      sig: await signEc(sigPriv, loginMessage(deviceId, ts)),
    });
    await loginP;

    const revokedP = waitEvent<{ deviceId: string }>(linked, EVENTS.SERVER.DEVICE_REVOKED);
    const disconnectP = new Promise<void>((resolve) => linked.once('disconnect', () => resolve()));
    owner.emit(EVENTS.CLIENT.DEVICE_REVOKE, { deviceId });
    expect((await revokedP).deviceId).toBe(deviceId);
    await disconnectP;
    expect(linked.connected).toBe(false);

    // Token dropped, row marked revoked, push target gone.
    const row = harnessC.deviceStore.get(String(self.userId), deviceId);
    expect(row?.revoked).toBe(true);
    expect(row?.pushToken).toBeNull();
    expect(harnessC.deviceStore.pushTargets(String(self.userId))).toHaveLength(0);

    // A fresh device:login is refused as revoked.
    const linked2 = tracked(harnessC.port);
    await connect(linked2);
    const ts2 = Date.now();
    const errP = waitEvent<DeviceLoginErrorPayload>(linked2, EVENTS.SERVER.DEVICE_LOGIN_ERROR);
    linked2.emit(EVENTS.CLIENT.DEVICE_LOGIN, {
      deviceId,
      ts: ts2,
      sig: await signEc(sigPriv, loginMessage(deviceId, ts2)),
    });
    expect((await errP).reason).toBe('revoked');

    // Owner's list reflects the revocation.
    const listP = waitEvent<DeviceListResultPayload>(owner, EVENTS.SERVER.DEVICE_LIST_RESULT);
    owner.emit(EVENTS.CLIENT.DEVICE_LIST);
    const list = await listP;
    const revokedDto = list.devices.find((d) => d.deviceId === deviceId);
    expect(revokedDto?.revoked).toBe(true);

    owner.disconnect();
    linked2.disconnect();
    expect(encPriv).toBeDefined();
  });
});

// ── zero-content gate (live, through the real server) ─────────────────

describe('zero-content gate (live)', () => {
  test('sentinel DM to an offline device produces a content-free FCM request', async () => {
    sink.requests.length = 0;

    const recipient = tracked(harnessC.port);
    await connect(recipient);
    await joinAs(recipient, 'sentinel_to_user', { deviceId: 'dev_sentinel_rec' });
    const regP = waitEvent<PushResultPayload>(recipient, EVENTS.SERVER.PUSH_RESULT);
    recipient.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_route_abc123', platform: 'fcm' });
    expect((await regP).ok).toBe(true);
    const setP = waitEvent<PushResultPayload>(recipient, EVENTS.SERVER.PUSH_RESULT);
    recipient.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    expect((await setP).ok).toBe(true);
    // Recipient goes offline — the push must fire from the QUEUE path.
    recipient.disconnect();
    await delay(50);

    const sender = tracked(harnessC.port);
    await connect(sender);
    await joinAs(sender, 'sentinel_from_user');
    sender.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'sentinel_to_user',
      ciphertext: 'SENTINEL_CIPHERTEXT_DO_NOT_LEAK_9876543210',
      iv: 'aXY=',
    });

    await waitFor(() => sink.sends().length > 0, 'sentinel push captured');
    const [send] = sink.sends();
    expect(send).toBeDefined();
    const body = String(send?.body ?? '');
    // The exact request: fixed title/body + routing token, NOTHING else.
    const parsed = JSON.parse(body) as { message: Record<string, unknown> };
    expect(Object.keys(parsed)).toEqual(['message']);
    expect(parsed.message['token']).toBe('tok_route_abc123');
    expect(parsed.message['notification']).toEqual({
      title: 'Scattered Keyhole',
      body: 'New message',
    });
    expect(body).not.toContain('SENTINEL');
    expect(body).not.toContain('sentinel');
    expect(body).not.toContain('ciphertext');
    expect(sink.sends()).toHaveLength(1);

    sender.disconnect();
  });
});

// ── push decision table (wire) ─────────────────────────────────────────

describe('push decision table (wire)', () => {
  test('live DM: connected device A excluded, offline device B pushes', async () => {
    sink.requests.length = 0;

    const devA = tracked(harnessC.port);
    await connect(devA);
    await joinAs(devA, 'multidev_rec', { deviceId: 'dev_multi_a' });
    const regA = waitEvent<PushResultPayload>(devA, EVENTS.SERVER.PUSH_RESULT);
    devA.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_multi_a', platform: 'fcm' });
    await regA;
    const setA = waitEvent<PushResultPayload>(devA, EVENTS.SERVER.PUSH_RESULT);
    devA.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    await setA;

    // Device B of the same account: token + enabled, then offline.
    const devB = tracked(harnessC.port);
    await connect(devB);
    await joinAs(devB, 'multidev_rec', { deviceId: 'dev_multi_b' });
    const regB = waitEvent<PushResultPayload>(devB, EVENTS.SERVER.PUSH_RESULT);
    devB.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_multi_b', platform: 'fcm' });
    await regB;
    const setB = waitEvent<PushResultPayload>(devB, EVENTS.SERVER.PUSH_RESULT);
    devB.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    await setB;
    devB.disconnect();
    await delay(50);

    const onA = waitEvent<PrivateMessage>(devA, EVENTS.SERVER.PRIVATE_MESSAGE);
    const sender = tracked(harnessC.port);
    await connect(sender);
    await joinAs(sender, 'multidev_sender');
    sender.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'multidev_rec',
      ciphertext: 'live-dm',
      iv: 'aXY=',
    });
    await onA; // device A saw it live…

    await waitFor(() => sink.sends().length > 0, 'device B push');
    const tokens = sink
      .sends()
      .map((r) => (JSON.parse(r.body) as { message: { token: string } }).message.token);
    expect(tokens).toEqual(['tok_multi_b']); // …and was therefore not pushed to.

    devA.disconnect();
    sender.disconnect();
  });

  test('muted DM → no push', async () => {
    sink.requests.length = 0;
    const recipient = tracked(harnessC.port);
    await connect(recipient);
    await joinAs(recipient, 'muted_rec', { deviceId: 'dev_muted_rec' });
    const reg = waitEvent<PushResultPayload>(recipient, EVENTS.SERVER.PUSH_RESULT);
    recipient.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_muted', platform: 'fcm' });
    await reg;
    const set = waitEvent<PushResultPayload>(recipient, EVENTS.SERVER.PUSH_RESULT);
    recipient.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    await set;
    const prefSet = waitEvent<{ conversationKey: string }>(
      recipient,
      EVENTS.SERVER.NOTIF_PREFS_RESULT,
    );
    recipient.emit(EVENTS.CLIENT.NOTIF_PREFS_SET, {
      conversationKey: 'dm:muted_sender',
      muted: true,
      mentionOnly: false,
    });
    // SET is fire-and-forget; confirm through GET (which echoes the stored row).
    recipient.emit(EVENTS.CLIENT.NOTIF_PREFS_GET, { conversationKey: 'dm:muted_sender' });
    expect((await prefSet).conversationKey).toBe('dm:muted_sender');
    recipient.disconnect();
    await delay(50);

    const sender = tracked(harnessC.port);
    await connect(sender);
    await joinAs(sender, 'muted_sender');
    sender.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'muted_rec',
      ciphertext: 'muted-dm',
      iv: 'aXY=',
    });
    await delay(400);
    expect(sink.sends()).toHaveLength(0);
    sender.disconnect();
  });

  test('ephemeral group → no push; persistent group offline member → push', async () => {
    sink.requests.length = 0;

    const creator = tracked(harnessC.port);
    await connect(creator);
    await joinAs(creator, 'group_push_creator');

    const member = tracked(harnessC.port);
    await connect(member);
    await joinAs(member, 'group_push_member', { deviceId: 'dev_group_member' });
    const reg = waitEvent<PushResultPayload>(member, EVENTS.SERVER.PUSH_RESULT);
    member.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_group_member', platform: 'fcm' });
    await reg;
    const set = waitEvent<PushResultPayload>(member, EVENTS.SERVER.PUSH_RESULT);
    member.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    await set;

    // Both groups are created while the member is online.
    const ephP = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
    creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
      name: 'Ephemeral push group',
      members: ['group_push_member'],
    });
    const ephemeral = await ephP;
    const perP = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
    creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
      name: 'Persistent push group',
      members: ['group_push_member'],
      persistent: true,
    });
    const persistent = await perP;

    // Member goes offline.
    member.disconnect();
    await delay(50);

    creator.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: randomUUID(),
      groupId: ephemeral.groupId,
      ciphertexts: [{ to: 'group_push_member', ciphertext: 'eph-cipher', iv: 'aXY=' }],
    });
    await delay(300);
    expect(sink.sends()).toHaveLength(0); // nothing is stored for ephemeral rooms

    creator.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: randomUUID(),
      groupId: persistent.groupId,
      ciphertexts: [{ to: 'group_push_member', ciphertext: 'per-cipher', iv: 'aXY=' }],
    });
    await waitFor(() => sink.sends().length > 0, 'persistent group push');
    expect(sink.sends()).toHaveLength(1);

    creator.disconnect();
  });

  test('mention_only group → no push', async () => {
    sink.requests.length = 0;

    const creator = tracked(harnessC.port);
    await connect(creator);
    await joinAs(creator, 'mention_creator');

    const member = tracked(harnessC.port);
    await connect(member);
    const self = await joinAs(member, 'mention_member', { deviceId: 'dev_mention_member' });
    const reg = waitEvent<PushResultPayload>(member, EVENTS.SERVER.PUSH_RESULT);
    member.emit(EVENTS.CLIENT.PUSH_REGISTER, { token: 'tok_mention', platform: 'fcm' });
    await reg;
    const set = waitEvent<PushResultPayload>(member, EVENTS.SERVER.PUSH_RESULT);
    member.emit(EVENTS.CLIENT.PUSH_SET, { enabled: true });
    await set;

    const groupP = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
    creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
      name: 'Mention-only group',
      members: ['mention_member'],
      persistent: true,
    });
    const group = await groupP;

    const prefSet = waitEvent<{ conversationKey: string }>(
      member,
      EVENTS.SERVER.NOTIF_PREFS_RESULT,
    );
    member.emit(EVENTS.CLIENT.NOTIF_PREFS_SET, {
      conversationKey: `group:${group.groupId}`,
      muted: false,
      mentionOnly: true,
    });
    member.emit(EVENTS.CLIENT.NOTIF_PREFS_GET, { conversationKey: `group:${group.groupId}` });
    expect((await prefSet).conversationKey).toBe(`group:${group.groupId}`);
    member.disconnect();
    await delay(50);

    creator.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: randomUUID(),
      groupId: group.groupId,
      ciphertexts: [{ to: 'mention_member', ciphertext: 'mention-cipher', iv: 'aXY=' }],
    });
    await delay(400);
    expect(sink.sends()).toHaveLength(0);

    creator.disconnect();
    expect(self.userId).toBeDefined();
  });
});

// ── pre-login rate limit (harness D) ───────────────────────────────────

describe('pre-login rate limit', () => {
  test('device:pair:status spam is cut off by the IP limiter', async () => {
    const client = tracked(harnessD.port);
    await connect(client);

    let errors = 0;
    let expired = 0;
    client.on(EVENTS.SERVER.ERROR, (payload: ErrorPayload) => {
      if (payload.message.includes('Rate limit')) errors += 1;
    });
    client.on(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, (payload: DevicePairStatusResultPayload) => {
      if (payload.state === 'expired') expired += 1;
    });

    // The poll limiter has its own 30/min budget (split from join so a
    // second device behind the same NAT is not limited out of pairing);
    // spam past that budget to prove the cutoff still exists.
    for (let i = 0; i < 35; i += 1) {
      client.emit(EVENTS.CLIENT.DEVICE_PAIR_STATUS, { pairingId: 'pair_never_exists_xyz' });
    }
    await waitFor(() => errors > 0, 'rate limited status', 5000);

    expect(errors).toBeGreaterThanOrEqual(1);
    expect(expired).toBeGreaterThanOrEqual(1); // allowed ones still answered
    client.disconnect();
  });
});
