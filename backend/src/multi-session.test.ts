import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { Server as Engine } from '@socket.io/bun-engine';
import pino from 'pino';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import { DeviceStore } from './devices';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore } from './group-store';
import { KickVoteStore } from './kick-vote-store';
import { MediaAuth } from './media-auth';
import { MessageStore } from './message-store';
import { NotificationPrefsStore } from './notification-prefs-store';
import { OfflineMessageStore } from './offline-message-store';
import { ProfileStore } from './profile-store';
import { RateLimiterRegistry } from './rate-limiter';
import { createServer } from './server';
import { TombstoneStore } from './tombstone-store';
import type {
  ClientToServerEvents,
  GroupInfo,
  GroupMessage,
  PrivateMessage,
  ServerToClientEvents,
  UserInfo,
} from './types';
import { EVENTS } from './types';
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

// ── harness (persistent rooms ON so 14.2 replay is exercised) ──────────

type Harness = {
  readonly port: number;
  readonly offlineMessageStore: OfflineMessageStore;
  readonly stop: () => void;
};

function startHarness(): Harness {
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
    undefined, // no push provider: these tests are about sessions, not push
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
    offlineMessageStore,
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

const harness = startHarness();
const clients: TestClient[] = [];

function tracked(): TestClient {
  const c = createClient(harness.port);
  clients.push(c);
  return c;
}

async function disconnectAndClose(client: TestClient): Promise<void> {
  if (!client.connected) return;
  const closed = new Promise<void>((resolve) => client.once('disconnect', () => resolve()));
  client.disconnect();
  await closed;
}

afterAll(() => {
  harness.stop();
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
});

// ── multi-session presence + fan-out ───────────────────────────────────

describe('multi-session', () => {
  test('two sessions: one join/leave on presence, both get fan-out, last socket leaves', async () => {
    const observer = tracked();
    await connect(observer);
    await joinAs(observer, 'ms_observer');

    let joins = 0;
    let leaves = 0;
    observer.on(EVENTS.SERVER.USER_JOINED, (info: UserInfo) => {
      if (info.username === 'ms_user') joins += 1;
    });
    observer.on(EVENTS.SERVER.USER_LEFT, (payload: { username: string }) => {
      if (payload.username === 'ms_user') leaves += 1;
    });

    const a1 = tracked();
    await connect(a1);
    await joinAs(a1, 'ms_user', { deviceId: 'dev_s1', name: 'Session one' });
    await waitFor(() => joins === 1, 'first USER_JOINED');
    expect(leaves).toBe(0);

    // Second device: side attach — the user is already online, no re-join.
    const a2 = tracked();
    await connect(a2);
    await joinAs(a2, 'ms_user', { deviceId: 'dev_s2', name: 'Session two' });
    await delay(250);
    expect(joins).toBe(1);
    expect(leaves).toBe(0);

    // Both sessions receive the same DM fan-out.
    const buddy = tracked();
    await connect(buddy);
    await joinAs(buddy, 'ms_buddy');
    const onA1 = waitEvent<PrivateMessage>(a1, EVENTS.SERVER.PRIVATE_MESSAGE);
    const onA2 = waitEvent<PrivateMessage>(a2, EVENTS.SERVER.PRIVATE_MESSAGE);
    buddy.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'ms_user',
      ciphertext: 'to-both-sessions',
      iv: 'aXY=',
    });
    const [m1, m2] = await Promise.all([onA1, onA2]);
    expect(m1.ciphertext).toBe('to-both-sessions');
    expect(m2.ciphertext).toBe('to-both-sessions');

    // Anchor drops: account stays online (side socket promoted), no leave.
    await disconnectAndClose(a1);
    await delay(250);
    expect(leaves).toBe(0);

    const onA2again = waitEvent<PrivateMessage>(a2, EVENTS.SERVER.PRIVATE_MESSAGE);
    buddy.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'ms_user',
      ciphertext: 'still-online',
      iv: 'aXY=',
    });
    expect((await onA2again).ciphertext).toBe('still-online');

    // Last socket drops → exactly one USER_LEFT.
    await disconnectAndClose(a2);
    await waitFor(() => leaves === 1, 'USER_LEFT on last socket');
    expect(joins).toBe(1);

    buddy.disconnect();
    observer.disconnect();
  });

  test('legacy login (no deviceId) kicks every existing session', async () => {
    const observer = tracked();
    await connect(observer);
    await joinAs(observer, 'ms_leg_observer');

    const s1 = tracked();
    await connect(s1);
    await joinAs(s1, 'ms_legacy', { deviceId: 'dev_l1' });
    const s2 = tracked();
    await connect(s2);
    await joinAs(s2, 'ms_legacy', { deviceId: 'dev_l2' });

    const kicked1 = new Promise<void>((resolve) => s1.once('disconnect', () => resolve()));
    const kicked2 = new Promise<void>((resolve) => s2.once('disconnect', () => resolve()));

    const s3 = tracked();
    await connect(s3);
    await joinAs(s3, 'ms_legacy'); // no deviceId → pre-device semantics

    await Promise.all([kicked1, kicked2]);
    expect(s1.connected).toBe(false);
    expect(s2.connected).toBe(false);
    expect(s3.connected).toBe(true);

    s3.disconnect();
    observer.disconnect();
  });

  test('same-device re-login replaces only that device, other sessions stay', async () => {
    const b1 = tracked();
    await connect(b1);
    await joinAs(b1, 'ms_replace', { deviceId: 'dev_r1' });
    const b2 = tracked();
    await connect(b2);
    await joinAs(b2, 'ms_replace', { deviceId: 'dev_r2' });

    const b1Kicked = new Promise<void>((resolve) => b1.once('disconnect', () => resolve()));
    const b1b = tracked();
    await connect(b1b);
    await joinAs(b1b, 'ms_replace', { deviceId: 'dev_r1' }); // same device id

    await b1Kicked;
    expect(b1.connected).toBe(false);
    await delay(150);
    expect(b2.connected).toBe(true); // different device untouched
    expect(b1b.connected).toBe(true);

    b1b.disconnect();
    b2.disconnect();
  });

  test('direct-target call signaling rings only the anchor session', async () => {
    // Account with an anchor (first session) + a side socket (second device).
    const anchor = tracked();
    await connect(anchor);
    await joinAs(anchor, 'ms_caller', { deviceId: 'dev_c1', name: 'Laptop' });
    const side = tracked();
    await connect(side);
    await joinAs(side, 'ms_caller', { deviceId: 'dev_c2', name: 'Phone' });

    // Callee with the same anchor + side layout.
    const calleeAnchor = tracked();
    await connect(calleeAnchor);
    await joinAs(calleeAnchor, 'ms_callee', { deviceId: 'dev_k1', name: 'Desk' });
    const calleeSide = tracked();
    await connect(calleeSide);
    await joinAs(calleeSide, 'ms_callee', { deviceId: 'dev_k2', name: 'Tablet' });

    let sideRang = false;
    calleeSide.on(EVENTS.SERVER.CALL_OFFER, () => {
      sideRang = true;
    });
    const onAnchor = waitEvent<{ fromUsername: string; sdp: string }>(
      calleeAnchor,
      EVENTS.SERVER.CALL_OFFER,
    );
    anchor.emit(EVENTS.CLIENT.CALL_OFFER, { to: 'ms_callee', sdp: 'v=0-test' });

    const offer = await onAnchor;
    expect(offer.fromUsername).toBe('ms_caller');
    expect(offer.sdp).toBe('v=0-test');
    await delay(250);
    // Spec decision 6: the second device must NOT ring for a call the
    // account already has open (documented v1 limitation).
    expect(sideRang).toBe(false);

    anchor.disconnect();
    side.disconnect();
    calleeAnchor.disconnect();
    calleeSide.disconnect();
  });
});

// ── offline queue drain ────────────────────────────────────────────────

describe('offline queue', () => {
  test('queued DMs drain exactly once, to the first session only', async () => {
    // The recipient must be known to the directory before messages can be
    // queued for them — join once, then go fully offline.
    const warmup = tracked();
    await connect(warmup);
    await joinAs(warmup, 'q_recipient', { deviceId: 'dev_q0' });
    await disconnectAndClose(warmup);
    await delay(100);

    const buddy = tracked();
    await connect(buddy);
    await joinAs(buddy, 'q_buddy');
    buddy.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'q_recipient',
      ciphertext: 'queued-one',
      iv: 'aXY=',
    });
    // Distinct timestamps: the queue orders by timestamp, and two sends in
    // the same millisecond would tie-break on the random message id.
    await delay(5);
    buddy.emit(EVENTS.CLIENT.MESSAGE_SEND, {
      id: randomUUID(),
      to: 'q_recipient',
      ciphertext: 'queued-two',
      iv: 'aXY=',
    });
    await delay(250);

    const first = tracked();
    const gotFirst: string[] = [];
    first.on(EVENTS.SERVER.PRIVATE_MESSAGE, (msg: PrivateMessage) => {
      gotFirst.push(msg.ciphertext);
    });
    await connect(first);
    await joinAs(first, 'q_recipient', { deviceId: 'dev_q1' });
    await waitFor(() => gotFirst.length >= 2, 'first session drain');
    expect(gotFirst).toEqual(['queued-one', 'queued-two']);

    // Second session joins later: the queue is already empty.
    const second = tracked();
    const gotSecond: string[] = [];
    second.on(EVENTS.SERVER.PRIVATE_MESSAGE, (msg: PrivateMessage) => {
      gotSecond.push(msg.ciphertext);
    });
    await connect(second);
    await joinAs(second, 'q_recipient', { deviceId: 'dev_q2' });
    await delay(400);
    expect(gotSecond).toHaveLength(0);

    buddy.disconnect();
    first.disconnect();
    second.disconnect();
  });
});

// ── 14.2 gap tests ─────────────────────────────────────────────────────

describe('14.2 offline gaps', () => {
  test('ephemeral group: nothing queued, nothing on rejoin', async () => {
    const creator = tracked();
    await connect(creator);
    await joinAs(creator, 'gap_eph_creator');

    const member = tracked();
    await connect(member);
    await joinAs(member, 'gap_eph_member');

    const groupP = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
    creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
      name: 'Gap ephemeral',
      members: ['gap_eph_member'],
    });
    const group = await groupP;

    // Member leaves BEFORE the message — ephemeral rooms are fail-fast.
    await disconnectAndClose(member);
    await delay(100);
    creator.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: randomUUID(),
      groupId: group.groupId,
      ciphertexts: [{ to: 'gap_eph_member', ciphertext: 'ephemeral-should-vanish', iv: 'aXY=' }],
    });
    await delay(300);

    // No DM-style queue row exists for the group message…
    expect(harness.offlineMessageStore.takeFor('gap_eph_member')).toHaveLength(0);

    // …and rejoining surfaces nothing.
    const received: string[] = [];
    const member2 = tracked();
    member2.on(EVENTS.SERVER.GROUP_MESSAGE, (msg: GroupMessage) => {
      for (const c of msg.ciphertexts) received.push(c.ciphertext);
    });
    await connect(member2);
    await joinAs(member2, 'gap_eph_member');
    await delay(400);
    expect(received).toHaveLength(0);

    creator.disconnect();
    member2.disconnect();
  });

  test('persistent group: message stored and replayed on rejoin', async () => {
    const creator = tracked();
    await connect(creator);
    await joinAs(creator, 'gap_per_creator');

    const member = tracked();
    await connect(member);
    await joinAs(member, 'gap_per_member');

    const groupP = waitEvent<GroupInfo>(creator, EVENTS.SERVER.GROUP_CREATED);
    creator.emit(EVENTS.CLIENT.GROUP_CREATE, {
      name: 'Gap persistent',
      members: ['gap_per_member'],
      persistent: true,
    });
    const group = await groupP;

    await disconnectAndClose(member);
    await delay(100);
    creator.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: randomUUID(),
      groupId: group.groupId,
      ciphertexts: [{ to: 'gap_per_member', ciphertext: 'persistent-kept', iv: 'aXY=' }],
    });
    await delay(300);

    // Rejoin: sendSnapshots replays the stored ciphertext.
    const received: string[] = [];
    const member2 = tracked();
    member2.on(EVENTS.SERVER.GROUP_MESSAGE, (msg: GroupMessage) => {
      for (const c of msg.ciphertexts) received.push(c.ciphertext);
    });
    await connect(member2);
    await joinAs(member2, 'gap_per_member');
    await waitFor(() => received.includes('persistent-kept'), 'persistent replay');
    expect(received).toContain('persistent-kept');

    creator.disconnect();
    member2.disconnect();
  });
});
