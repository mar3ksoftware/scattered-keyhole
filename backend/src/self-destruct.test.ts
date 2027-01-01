import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { Server as Engine } from '@socket.io/bun-engine';
import pino from 'pino';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore, type SelfDestructPurge } from './group-store';
import { KickVoteStore } from './kick-vote-store';
import { MediaAuth } from './media-auth';
import { MessageStore } from './message-store';
import { OfflineMessageStore } from './offline-message-store';
import { ProfileStore } from './profile-store';
import { RateLimiterRegistry } from './rate-limiter';
import { createServer } from './server';
import { TombstoneStore } from './tombstone-store';
import type {
  ErrorPayload,
  GroupDeletedPayload,
  GroupInfo,
  GroupSelfDestructChangedPayload,
  UserInfo,
} from './types';
import { EVENTS, UserId } from './types';
import { UserDirectory } from './user-directory';
import { UserRegistry } from './user-registry';

// Item 15.2 — self-destruct rooms: rule semantics + restart-safe sweep at
// the store level, permission/broadcast/purge at the wire level.

const DAY_MS = 86_400_000;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uuid = (n: number): string => `${n.toString().padStart(8, '0')}-0000-4000-8000-000000000000`;
const creator = (name: string): UserInfo => ({
  userId: UserId(`u_${name}`),
  username: name,
  socketId: null as unknown as never,
  joinedAt: 0,
});

describe('Item 15.2 — self-destruct rules (store)', () => {
  test('set applies rules, omitted fields keep their value, null/0 clear', () => {
    const store = new GroupStore({ sweepIntervalMs: 0 });
    const group = store.createGroup('rules', creator('a'));

    const withAt = store.setSelfDestruct(group.groupId, { destroyAt: 12_345 });
    expect(withAt?.destroyAt).toBe(12_345);
    expect(withAt?.idleDays).toBeNull();

    const both = store.setSelfDestruct(group.groupId, { idleDays: 30 });
    expect(both?.destroyAt).toBe(12_345);
    expect(both?.idleDays).toBe(30);

    const clearedAt = store.setSelfDestruct(group.groupId, { destroyAt: null });
    expect(clearedAt?.destroyAt).toBeNull();
    expect(clearedAt?.idleDays).toBe(30);

    const clearedIdle = store.setSelfDestruct(group.groupId, { idleDays: 0 });
    expect(clearedIdle?.idleDays).toBeNull();
    store.destroy();
  });

  test('idle window: activity resets the clock, silence becomes due', () => {
    let t = 1_000_000;
    const store = new GroupStore({ sweepIntervalMs: 0, now: () => t });
    const group = store.createGroup('idle', creator('a'));
    store.setSelfDestruct(group.groupId, { idleDays: 1 });

    // One second before the window closes: not due.
    t += DAY_MS - 1000;
    expect(store.sweepSelfDestruct().groups).toHaveLength(0);

    // Activity resets the idle clock (group message send path).
    store.touchGroup(group.groupId);
    t += DAY_MS - 1000;
    expect(store.sweepSelfDestruct().groups).toHaveLength(0);

    // Without further activity the room becomes due and is removed.
    t += 2000;
    const purge = store.sweepSelfDestruct();
    expect(purge.groups.map((g) => g.groupId)).toContain(group.groupId);
    expect(purge.orphanIds).toHaveLength(0);
    expect(store.getGroup(group.groupId)).toBeUndefined();
    store.destroy();
  });

  test('a past destroyAt purges on the sweep, exactly once', () => {
    const store = new GroupStore({ sweepIntervalMs: 0 });
    const group = store.createGroup('past', creator('a'));
    store.setSelfDestruct(group.groupId, { destroyAt: Date.now() - 1 });

    const first = store.sweepSelfDestruct();
    expect(first.groups).toHaveLength(1);
    expect(first.orphanIds).toHaveLength(0);
    expect(store.sweepSelfDestruct().groups).toHaveLength(0);
    store.destroy();
  });

  test('the sweep timer hands due rooms to the purge handler', async () => {
    const store = new GroupStore({ sweepIntervalMs: 10 });
    const group = store.createGroup('timer', creator('a'));
    store.setSelfDestruct(group.groupId, { destroyAt: Date.now() - 1 });
    const seen: SelfDestructPurge[] = [];
    store.setSelfDestructHandler((purge) => seen.push(purge));

    await delay(80);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.groups.map((g) => g.groupId)).toContain(group.groupId);
    expect(store.getGroup(group.groupId)).toBeUndefined();
    store.destroy();
  });

  test('restart-safe: a fresh store from the same DB still sweeps', () => {
    const db = new Database(':memory:');
    const store1 = new GroupStore({ db, sweepIntervalMs: 0 });
    const group = store1.createGroup('restart', creator('a'));
    store1.setSelfDestruct(group.groupId, { destroyAt: Date.now() + 3_600_000 });
    // Shutdown with the deadline still ahead — no sweep happened.
    store1.destroy();

    // Groups are memory-only, so the fresh instance has no group row, but
    // the rule survived in SQLite as an orphan rule.
    const store2 = new GroupStore({ db, sweepIntervalMs: 0 });
    expect(store2.sweepSelfDestruct(Date.now() + 1_800_000).orphanIds).toHaveLength(0);

    const purge = store2.sweepSelfDestruct(Date.now() + 7_200_000);
    expect(purge.orphanIds).toContain(group.groupId);
    expect(purge.groups).toHaveLength(0);
    expect(store2.sweepSelfDestruct(Date.now() + 7_200_000).orphanIds).toHaveLength(0);

    const rows = db.query('SELECT group_id FROM group_selfdestruct').all();
    expect(rows).toHaveLength(0);
    store2.destroy();
    db.close();
  });

  test('clearing both rules deletes the persisted row', () => {
    const db = new Database(':memory:');
    const store = new GroupStore({ db, sweepIntervalMs: 0 });
    const group = store.createGroup('clear', creator('a'));

    store.setSelfDestruct(group.groupId, { destroyAt: Date.now() + DAY_MS });
    expect(db.query('SELECT group_id FROM group_selfdestruct').all()).toHaveLength(1);

    store.setSelfDestruct(group.groupId, { destroyAt: null, idleDays: 0 });
    expect(db.query('SELECT group_id FROM group_selfdestruct').all()).toHaveLength(0);
    store.destroy();
    db.close();
  });
});

// ── Wire-level: permission, broadcast, purge ─────────────────────────────

type TestClient = ReturnType<typeof Client>;

function createClient(port: number) {
  return Client(`http://localhost:${port}`, {
    path: '/socket.io/',
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
    forceNew: true,
  });
}
async function connect(c: TestClient) {
  return new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error('ct')), 5000);
    c.once('connect', () => {
      clearTimeout(t);
      res();
    });
    c.once('connect_error', (e: Error) => {
      clearTimeout(t);
      rej(e);
    });
    c.connect();
  });
}
function waitEvent<T>(c: TestClient, ev: string, ms = 5000): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout ${ev}`)), ms);
    c.once(ev, (p: T) => {
      clearTimeout(t);
      res(p);
    });
  });
}
async function join(c: TestClient, name: string) {
  c.emit(EVENTS.CLIENT.USER_JOIN, { username: name });
  await waitEvent(c, EVENTS.SERVER.USER_JOINED);
}
async function createGroup(owner: TestClient, name: string, members: string[]) {
  owner.emit(EVENTS.CLIENT.GROUP_CREATE, { name, members });
  return await waitEvent<GroupInfo>(owner, EVENTS.SERVER.GROUP_CREATED);
}

let db: Database;
let io: Server;
let engine: Engine;
let bunServer: ReturnType<typeof Bun.serve>;
let port: number;
let userRegistry: UserRegistry;
let rateLimiters: RateLimiterRegistry;
let accountStore: AccountStore;
let groupStore: GroupStore;
let userDirectory: UserDirectory;
let kickVoteStore: KickVoteStore;
let mediaAuth: MediaAuth;
let profileStore: ProfileStore;
let dmSettingsStore: DmSettingsStore;
let tombstoneStore: TombstoneStore;
let messageStore: MessageStore;
let offlineMessageStore: OfflineMessageStore;
let groupInviteStore: GroupInviteStore;
let abuseReportStore: AbuseReportStore;
const clients: TestClient[] = [];

beforeAll(async () => {
  db = new Database(':memory:');
  engine = new Engine({ path: '/socket.io/' });
  io = new Server({ cors: { origin: '*' } });
  io.bind(engine);
  userRegistry = new UserRegistry();
  rateLimiters = new RateLimiterRegistry();
  accountStore = new AccountStore(db);
  groupStore = new GroupStore({ db });
  userDirectory = new UserDirectory(db);
  kickVoteStore = new KickVoteStore();
  mediaAuth = new MediaAuth();
  profileStore = new ProfileStore();
  dmSettingsStore = new DmSettingsStore();
  tombstoneStore = new TombstoneStore();
  messageStore = new MessageStore(db);
  offlineMessageStore = new OfflineMessageStore(db);
  groupInviteStore = new GroupInviteStore();
  abuseReportStore = new AbuseReportStore(db);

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
    null,
    groupInviteStore,
    abuseReportStore,
    pino({ level: 'silent' }),
  );
  const handler = engine.handler();
  bunServer = Bun.serve({
    port: 0,
    idleTimeout: 30,
    fetch: handler.fetch,
    websocket: handler.websocket,
  });
  port = bunServer.port as number;
});

afterAll(() => {
  bunServer.stop(true);
  io.close();
  userRegistry.destroy();
  kickVoteStore.destroy();
  rateLimiters.destroy();
  accountStore.destroy();
  groupStore.destroy();
  mediaAuth.destroy();
  profileStore.destroy();
  dmSettingsStore.destroy();
  tombstoneStore.destroy();
  groupInviteStore.destroy();
  db.close();
});

afterEach(() => {
  for (const c of clients.splice(0)) c.disconnect();
});

async function twoUsers(prefix: string): Promise<[TestClient, TestClient]> {
  const a = createClient(port);
  const b = createClient(port);
  clients.push(a, b);
  await Promise.all([connect(a), connect(b)]);
  await Promise.all([join(a, `${prefix}_a`), join(b, `${prefix}_b`)]);
  return [a, b];
}

describe('Item 15.2 — self-destruct on the wire', () => {
  test('SD1: moderators set and clear; a plain member is rejected', async () => {
    const [owner, member] = await twoUsers('sd1');
    const group = await createGroup(owner, 'SD1 group', ['sd1_b']);

    // The invited user is a plain member — the rule is moderator-only.
    const denied = waitEvent<ErrorPayload>(member, EVENTS.SERVER.ERROR);
    member.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, {
      groupId: group.groupId,
      idleDays: 5,
    });
    expect((await denied).message).toContain('Only moderators');

    // The owner sets both rules; every member (actor included) gets the
    // full state back — no optimistic update on the client.
    const ownerSeen = waitEvent<GroupSelfDestructChangedPayload>(
      owner,
      EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED,
    );
    const memberSeen = waitEvent<GroupSelfDestructChangedPayload>(
      member,
      EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED,
    );
    const destroyAt = Date.now() + DAY_MS;
    owner.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, {
      groupId: group.groupId,
      destroyAt,
      idleDays: 3,
    });
    const [fromOwner, fromMember] = await Promise.all([ownerSeen, memberSeen]);
    expect(fromOwner.groupId).toBe(group.groupId);
    expect(fromOwner.destroyAt).toBe(destroyAt);
    expect(fromOwner.idleDays).toBe(3);
    expect(fromMember.destroyAt).toBe(destroyAt);
    expect(fromMember.idleDays).toBe(3);

    // Clearing broadcasts nulls for both fields.
    const ownerClear = waitEvent<GroupSelfDestructChangedPayload>(
      owner,
      EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED,
    );
    owner.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, {
      groupId: group.groupId,
      destroyAt: null,
      idleDays: null,
    });
    const cleared = await ownerClear;
    expect(cleared.destroyAt).toBeNull();
    expect(cleared.idleDays).toBeNull();
  });

  test('SD2: a past deadline purges the room and every persisted row', async () => {
    const [owner, member] = await twoUsers('sd2');
    const group = await createGroup(owner, 'SD2 group', ['sd2_b']);

    // Persisted rows the purge must remove.
    messageStore.store({
      id: uuid(1),
      groupId: group.groupId,
      from: 'u_sd2a',
      fromUsername: 'sd2_a',
      ciphertexts: [{ to: 'sd2_b', ciphertext: 'c', iv: 'aXY=' }],
      timestamp: Date.now(),
    });
    tombstoneStore.create({ messageId: uuid(2), groupId: group.groupId });
    groupInviteStore.create({
      groupId: group.groupId,
      keyHash: 'hash',
      createdBy: UserId('u_sd2a'),
      expiresAt: Date.now() + 60_000,
      maxUses: 5,
      approval: false,
    });
    expect(messageStore.forGroup(group.groupId)).toHaveLength(1);
    expect(tombstoneStore.listFor({ groupId: group.groupId })).toHaveLength(1);
    expect(groupInviteStore.list(group.groupId)).toHaveLength(1);

    const ownerDeleted = waitEvent<GroupDeletedPayload>(owner, EVENTS.SERVER.GROUP_DELETED);
    const memberDeleted = waitEvent<GroupDeletedPayload>(member, EVENTS.SERVER.GROUP_DELETED);
    // A past deadline is legal on set; the sweeper purges on its next tick.
    owner.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, {
      groupId: group.groupId,
      destroyAt: Date.now() - 1,
    });
    const [d1, d2] = await Promise.all([ownerDeleted, memberDeleted]);
    expect(d1.groupId).toBe(group.groupId);
    expect(d1.reason).toBe('selfdestruct');
    expect(d2.groupId).toBe(group.groupId);

    // Every persisted trace of the room is gone.
    expect(messageStore.forGroup(group.groupId)).toHaveLength(0);
    expect(tombstoneStore.listFor({ groupId: group.groupId })).toHaveLength(0);
    expect(groupInviteStore.list(group.groupId)).toHaveLength(0);

    // The group row is gone too: further sets find no group.
    const gone = waitEvent<ErrorPayload>(owner, EVENTS.SERVER.ERROR);
    owner.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, {
      groupId: group.groupId,
      idleDays: 5,
    });
    expect((await gone).message).toBe('Group not found');
  });
});
