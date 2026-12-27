import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { Server as Engine } from '@socket.io/bun-engine';
import pino from 'pino';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore } from './group-store';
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
  GroupInfo,
  GroupInviteCreatedPayload,
  GroupInviteListResultPayload,
  GroupJoinDecidedPayload,
  GroupJoinErrorPayload,
  GroupJoinRequestedPayload,
  GroupJoinRequestsResultPayload,
  GroupJoinResultPayload,
  MessageDeletedPayload,
  MessageRejectedPayload,
  NoticePayload,
  PollVotedPayload,
  ReportAckedPayload,
} from './types';
import { CONSTANTS, EVENTS } from './types';
import { UserDirectory } from './user-directory';
import { UserRegistry } from './user-registry';

// Item 12 — groups parity: invites/QR joins, moderator role, announce
// channel, polls v2 relay shapes, hashed abuse mailbox.

type TestClient = ReturnType<typeof Client>;

function makeUrl(port: number) {
  return `http://localhost:${port}`;
}
function createClient(port: number) {
  return Client(makeUrl(port), {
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
/// Waits for the first `ev` that satisfies [pred]. Needed when a member's
/// inbox may still hold an older copy of the same event (a group member's
/// creation snapshot can land after the listener for a later update was
/// already attached — FIFO delivery makes the stale copy win a plain
/// `once`).
function waitEventWhere<T>(
  c: TestClient,
  ev: string,
  pred: (p: T) => boolean,
  ms = 5000,
): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout ${ev}`)), ms);
    const handler = (p: T) => {
      if (!pred(p)) return;
      clearTimeout(t);
      c.off(ev, handler);
      res(p);
    };
    c.on(ev, handler);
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
const uuid = (n: number): string => `${n.toString().padStart(8, '0')}-0000-4000-8000-000000000000`;
const keyHashOf = (key: string): string => createHash('sha256').update(key).digest('base64url');
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  groupStore = new GroupStore();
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

describe('Item 12.1 — invite lifecycle', () => {
  test('IL1: create/list/revoke never expose key material; raw key rejected', async () => {
    const [a, b] = await twoUsers('il1');
    const group = await createGroup(a, 'IL1 group', []);
    const secretKey = 'plaintext-join-key-material-32b!!';
    const keyHash = keyHashOf(secretKey);

    const created = waitEvent<GroupInviteCreatedPayload>(a, EVENTS.SERVER.GROUP_INVITE_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash,
      expiresMs: 60_000,
      maxUses: 5,
      approval: false,
    });
    const invite = await created;
    expect(invite.groupId).toBe(group.groupId);
    expect(invite.maxUses).toBe(5);

    const listed = waitEvent<GroupInviteListResultPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_LIST_RESULT,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_LIST, { groupId: group.groupId });
    const list = await listed;
    expect(list.invites).toHaveLength(1);
    // The wire carries metadata only — no key hash, no plaintext key.
    const wire = JSON.stringify(list);
    expect(wire).not.toContain(keyHash);
    expect(wire).not.toContain(secretKey);
    expect(Object.keys(list.invites[0] ?? {}).sort()).toEqual([
      'approval',
      'createdAt',
      'expiresAt',
      'inviteId',
      'maxUses',
      'revoked',
      'uses',
    ]);

    // The raw secret is not a valid wire value at all: only the 43-char
    // base64url hash shape ever reaches the store (hash-only at rest).
    const rawKeyJoin = waitEvent<GroupJoinErrorPayload>(b, EVENTS.SERVER.GROUP_JOIN_ERROR);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash: secretKey });
    expect((await rawKeyJoin).reason).toBe('invalid_key');

    const revoked = waitEvent<GroupInviteListResultPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_LIST_RESULT,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_REVOKE, {
      groupId: group.groupId,
      inviteId: invite.inviteId,
    });
    const afterRevoke = await revoked;
    expect(afterRevoke.invites[0]?.revoked).toBe(true);
  });

  test('IL2: correct key joins, rejoin is idempotent and does not burn uses', async () => {
    const [a, b] = await twoUsers('il2');
    const group = await createGroup(a, 'IL2 group', []);
    const keyHash = keyHashOf('il2-secret-key');

    const created = waitEvent<GroupInviteCreatedPayload>(a, EVENTS.SERVER.GROUP_INVITE_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, { groupId: group.groupId, keyHash });
    const invite = await created;

    const joined = waitEvent<GroupJoinResultPayload>(b, EVENTS.SERVER.GROUP_JOIN_RESULT);
    const snapshot = waitEvent<GroupInfo>(b, EVENTS.SERVER.GROUP_CREATED);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    const [result, groupSnap] = await Promise.all([joined, snapshot]);
    expect(result.status).toBe('member');
    expect(groupSnap.members.map((m) => m.username)).toContain('il2_b');

    // Idempotent rejoin: member status again, no extra use consumed.
    const rejoined = waitEvent<GroupJoinResultPayload>(b, EVENTS.SERVER.GROUP_JOIN_RESULT);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    expect((await rejoined).status).toBe('member');

    const listed = waitEvent<GroupInviteListResultPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_LIST_RESULT,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_LIST, { groupId: group.groupId });
    const list = await listed;
    expect(list.invites.find((i) => i.inviteId === invite.inviteId)?.uses).toBe(1);
  });

  test('IL3: expired, revoked and exhausted invites give distinct reasons', async () => {
    const [a, b, c] = [createClient(port), createClient(port), createClient(port)];
    clients.push(a, b, c);
    await Promise.all([connect(a), connect(b), connect(c)]);
    await Promise.all([join(a, 'il3_a'), join(b, 'il3_b'), join(c, 'il3_c')]);
    const group = await createGroup(a, 'IL3 group', []);

    // Expired: zero-ms expiry is already in the past by join time.
    const expiredKey = keyHashOf('il3-expired');
    const createdExpired = waitEvent<GroupInviteCreatedPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_CREATED,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: expiredKey,
      expiresMs: 0,
    });
    await createdExpired;
    const expiredJoin = waitEvent<GroupJoinErrorPayload>(b, EVENTS.SERVER.GROUP_JOIN_ERROR);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash: expiredKey });
    expect((await expiredJoin).reason).toBe('expired');

    // Revoked.
    const revokedKey = keyHashOf('il3-revoked');
    const createdRevoked = waitEvent<GroupInviteCreatedPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_CREATED,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: revokedKey,
      maxUses: 5,
    });
    const revokedInvite = await createdRevoked;
    const revokedListed = waitEvent<GroupInviteListResultPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_LIST_RESULT,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_REVOKE, {
      groupId: group.groupId,
      inviteId: revokedInvite.inviteId,
    });
    await revokedListed;
    const revokedJoin = waitEvent<GroupJoinErrorPayload>(b, EVENTS.SERVER.GROUP_JOIN_ERROR);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash: revokedKey });
    expect((await revokedJoin).reason).toBe('revoked');

    // Exhausted: maxUses 1, first join consumes it.
    const singleKey = keyHashOf('il3-single');
    const createdSingle = waitEvent<GroupInviteCreatedPayload>(
      a,
      EVENTS.SERVER.GROUP_INVITE_CREATED,
    );
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: singleKey,
      maxUses: 1,
    });
    await createdSingle;
    const firstJoin = waitEvent<GroupJoinResultPayload>(b, EVENTS.SERVER.GROUP_JOIN_RESULT);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash: singleKey });
    expect((await firstJoin).status).toBe('member');
    const secondJoin = waitEvent<GroupJoinErrorPayload>(c, EVENTS.SERVER.GROUP_JOIN_ERROR);
    c.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash: singleKey });
    expect((await secondJoin).reason).toBe('exhausted');
  });

  test('IL4: group is full at the member cap', async () => {
    const owner = createClient(port);
    clients.push(owner);
    await connect(owner);
    await join(owner, 'il4_owner');
    const fillers: TestClient[] = [];
    for (let i = 0; i < CONSTANTS.MAX_GROUP_MEMBERS - 1; i += 1) {
      const s = createClient(port);
      clients.push(s);
      fillers.push(s);
    }
    await Promise.all(fillers.map((s) => connect(s)));
    await Promise.all(fillers.map((s, i) => join(s, `il4_u${i}`)));
    const group = await createGroup(
      owner,
      'IL4 full group',
      fillers.map((_, i) => `il4_u${i}`),
    );
    expect(group.members).toHaveLength(CONSTANTS.MAX_GROUP_MEMBERS);

    const joiner = createClient(port);
    clients.push(joiner);
    await connect(joiner);
    await join(joiner, 'il4_late');
    const keyHash = keyHashOf('il4-key');
    const created = waitEvent<GroupInviteCreatedPayload>(owner, EVENTS.SERVER.GROUP_INVITE_CREATED);
    owner.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, { groupId: group.groupId, keyHash });
    await created;
    const full = waitEvent<GroupJoinErrorPayload>(joiner, EVENTS.SERVER.GROUP_JOIN_ERROR);
    joiner.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    expect((await full).reason).toBe('full');
  });

  test('IL5: approval invite queues a request; moderator decides approve/reject', async () => {
    const [a, b, c] = [createClient(port), createClient(port), createClient(port)];
    clients.push(a, b, c);
    await Promise.all([connect(a), connect(b), connect(c)]);
    await Promise.all([join(a, 'il5_a'), join(b, 'il5_b'), join(c, 'il5_c')]);
    const group = await createGroup(a, 'IL5 group', []);
    const keyHash = keyHashOf('il5-key');

    const created = waitEvent<GroupInviteCreatedPayload>(a, EVENTS.SERVER.GROUP_INVITE_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash,
      approval: true,
    });
    await created;

    // b joins -> pending; the owner sees the request.
    const pendingResult = waitEvent<GroupJoinResultPayload>(b, EVENTS.SERVER.GROUP_JOIN_RESULT);
    const requested = waitEvent<GroupJoinRequestedPayload>(a, EVENTS.SERVER.GROUP_JOIN_REQUESTED);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    const [result, request] = await Promise.all([pendingResult, requested]);
    expect(result.status).toBe('pending');
    expect(request.username).toBe('il5_b');

    // Re-join while pending stays idempotent (single request).
    const pendingAgain = waitEvent<GroupJoinResultPayload>(b, EVENTS.SERVER.GROUP_JOIN_RESULT);
    b.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    expect((await pendingAgain).status).toBe('pending');

    const requests = waitEvent<GroupJoinRequestsResultPayload>(
      a,
      EVENTS.SERVER.GROUP_JOIN_REQUESTS_RESULT,
    );
    a.emit(EVENTS.CLIENT.GROUP_JOIN_REQUESTS, { groupId: group.groupId });
    const requestList = await requests;
    expect(requestList.requests.map((r) => r.username)).toEqual(['il5_b']);

    // Approve b: b becomes a member and hears the decision.
    const decided = waitEvent<GroupJoinDecidedPayload>(b, EVENTS.SERVER.GROUP_JOIN_DECIDED);
    const snapB = waitEvent<GroupInfo>(b, EVENTS.SERVER.GROUP_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_JOIN_DECIDE, {
      groupId: group.groupId,
      username: 'il5_b',
      approve: true,
    });
    const [decision, snap] = await Promise.all([decided, snapB]);
    expect(decision.approved).toBe(true);
    expect(snap.members.map((m) => m.username)).toContain('il5_b');

    // c joins -> pending, then gets rejected.
    const cPending = waitEvent<GroupJoinResultPayload>(c, EVENTS.SERVER.GROUP_JOIN_RESULT);
    c.emit(EVENTS.CLIENT.GROUP_JOIN, { room: group.groupId, keyHash });
    expect((await cPending).status).toBe('pending');
    const cDecided = waitEvent<GroupJoinDecidedPayload>(c, EVENTS.SERVER.GROUP_JOIN_DECIDED);
    a.emit(EVENTS.CLIENT.GROUP_JOIN_DECIDE, {
      groupId: group.groupId,
      username: 'il5_c',
      approve: false,
    });
    expect((await cDecided).approved).toBe(false);

    // Deciding a request twice is a clean error, not a crash.
    const duplicate = waitEvent<ErrorPayload>(a, EVENTS.SERVER.ERROR);
    a.emit(EVENTS.CLIENT.GROUP_JOIN_DECIDE, {
      groupId: group.groupId,
      username: 'il5_c',
      approve: false,
    });
    expect((await duplicate).message).toBe('Join request not found');
  });

  test('IL6: plain members cannot manage invites or join requests', async () => {
    const [a, b] = await twoUsers('il6');
    const group = await createGroup(a, 'IL6 group', ['il6_b']);

    const denied = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: keyHashOf('il6-key'),
    });
    expect((await denied).message).toBe('Only moderators can manage invites');

    const deniedList = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_INVITE_LIST, { groupId: group.groupId });
    expect((await deniedList).message).toBe('Only moderators can manage invites');

    const deniedRequests = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_JOIN_REQUESTS, { groupId: group.groupId });
    expect((await deniedRequests).message).toBe('Only moderators can manage join requests');
  });
});

describe('Item 12.1 — invite bruteforce gate', () => {
  test('BF1: wrong keys are uniformly invalid_key, then the per-IP bucket trips', async () => {
    const [a, b] = await twoUsers('bf1');
    const group = await createGroup(a, 'BF1 group', []);
    const created = waitEvent<GroupInviteCreatedPayload>(a, EVENTS.SERVER.GROUP_INVITE_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: keyHashOf('bf1-real-key'),
    });
    await created;

    // Wrong guesses: uniform invalid_key while the bucket has room, then
    // rate_limited. Spacing keeps the global per-socket bucket refilled so
    // the trip can only come from the per-IP guess budget.
    let sawRateLimit = false;
    for (let i = 0; i < 15 && !sawRateLimit; i += 1) {
      const err = waitEvent<GroupJoinErrorPayload>(b, EVENTS.SERVER.GROUP_JOIN_ERROR);
      b.emit(EVENTS.CLIENT.GROUP_JOIN, {
        room: group.groupId,
        keyHash: keyHashOf(`bf1-guess-${i}`),
      });
      const reason = (await err).reason;
      if (reason === 'rate_limited') sawRateLimit = true;
      else expect(reason).toBe('invalid_key');
      await delay(150);
    }
    expect(sawRateLimit).toBe(true);
  });
});

describe('Item 12.2 — roles and delete tightening', () => {
  test('RO1: admin grants moderator; moderator can delete and invite, not promote', async () => {
    const [a, b] = await twoUsers('ro1');
    const group = await createGroup(a, 'RO1 group', ['ro1_b']);

    // Owner grants the fixed moderator role. The snapshot must be the one
    // carrying the grant — b's inbox may still hold the original creation
    // snapshot (stale copy wins a plain `once`).
    const notice = waitEvent<NoticePayload>(b, EVENTS.SERVER.NOTICE);
    const snap = waitEventWhere<GroupInfo>(
      b,
      EVENTS.SERVER.GROUP_CREATED,
      (g) => g.members.find((m) => m.username === 'ro1_b')?.role === 'moderator',
    );
    a.emit(EVENTS.CLIENT.GROUP_MEMBER_ROLE, {
      groupId: group.groupId,
      username: 'ro1_b',
      role: 'moderator',
    });
    const [n, snapshot] = await Promise.all([notice, snap]);
    expect(n.message).toBe('You are now a moderator of RO1 group');
    expect(snapshot.members.find((m) => m.username === 'ro1_b')?.role).toBe('moderator');

    // Moderator redacts another member's message (delete-anywhere power).
    const c = createClient(port);
    clients.push(c);
    await connect(c);
    await join(c, 'ro1_c');
    const withC = waitEvent<GroupInfo>(c, EVENTS.SERVER.GROUP_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_MEMBER_ADD, { groupId: group.groupId, username: 'ro1_c' });
    await withC;

    const msgId = uuid(0x11);
    const sent = waitEvent<{ id: string }>(c, EVENTS.SERVER.GROUP_MESSAGE);
    c.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: msgId,
      groupId: group.groupId,
      ciphertexts: [{ to: 'ro1_a', ciphertext: 'x', iv: 'y' }],
    });
    await sent;

    const deleted = waitEvent<MessageDeletedPayload>(a, EVENTS.SERVER.MESSAGE_DELETED);
    b.emit(EVENTS.CLIENT.MESSAGE_REDACT, { groupId: group.groupId, targetId: msgId });
    await deleted;

    // Moderator can invite directly; cannot promote or change roles.
    const invited = waitEvent<GroupInviteCreatedPayload>(b, EVENTS.SERVER.GROUP_INVITE_CREATED);
    b.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
      groupId: group.groupId,
      keyHash: keyHashOf('ro1-key'),
    });
    await invited;

    const promoteDenied = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_MEMBER_PROMOTE, {
      groupId: group.groupId,
      username: 'ro1_c',
    });
    expect((await promoteDenied).message).toBe('Only admins can promote or demote members');

    const roleDenied = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_MEMBER_ROLE, {
      groupId: group.groupId,
      username: 'ro1_c',
      role: 'admin',
    });
    expect((await roleDenied).message).toBe('Only admins can change roles');

    // Moderator cannot touch room metadata or pin.
    const updateDenied = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_UPDATE, { groupId: group.groupId, name: 'Hijacked' });
    expect((await updateDenied).message).toBe('Only admins can update group info');

    const pinDenied = waitEvent<MessageRejectedPayload>(b, EVENTS.SERVER.MESSAGE_REJECTED);
    b.emit(EVENTS.CLIENT.MESSAGE_PIN, {
      groupId: group.groupId,
      targetId: uuid(0x12),
      pinned: true,
    });
    expect((await pinDenied).reason).toBe('Only admins can pin messages');
  });

  test('RO2: owner role is immutable; promote/demote aliases still work', async () => {
    const [a, b] = await twoUsers('ro2');
    const group = await createGroup(a, 'RO2 group', ['ro2_b']);

    const ownerDenied = waitEvent<ErrorPayload>(a, EVENTS.SERVER.ERROR);
    a.emit(EVENTS.CLIENT.GROUP_MEMBER_ROLE, {
      groupId: group.groupId,
      username: 'ro2_a',
      role: 'member',
    });
    expect((await ownerDenied).message).toBe('The owner role cannot be changed');

    // Legacy promote event: still admin-only, still notifies, and now also
    // carries the full member snapshot so roles refresh live. b was a member
    // at creation, so its inbox may still hold the stale creation snapshot
    // (isAdmin false) — wait for the one carrying the promotion.
    const promoted = waitEventWhere<GroupInfo>(
      b,
      EVENTS.SERVER.GROUP_CREATED,
      (g) => g.members.find((m) => m.username === 'ro2_b')?.isAdmin === true,
    );
    const promotedNotice = waitEvent<NoticePayload>(b, EVENTS.SERVER.NOTICE);
    a.emit(EVENTS.CLIENT.GROUP_MEMBER_PROMOTE, {
      groupId: group.groupId,
      username: 'ro2_b',
    });
    const [snap, n] = await Promise.all([promoted, promotedNotice]);
    expect(snap.members.find((m) => m.username === 'ro2_b')?.isAdmin).toBe(true);
    expect(n.message).toBe('You are now an admin of RO2 group');

    const demoted = waitEventWhere<GroupInfo>(
      b,
      EVENTS.SERVER.GROUP_CREATED,
      (g) => g.members.find((m) => m.username === 'ro2_b')?.isAdmin === false,
    );
    const demotedNotice = waitEvent<NoticePayload>(b, EVENTS.SERVER.NOTICE);
    a.emit(EVENTS.CLIENT.GROUP_MEMBER_DEMOTE, {
      groupId: group.groupId,
      username: 'ro2_b',
    });
    const [snap2, n2] = await Promise.all([demoted, demotedNotice]);
    expect(snap2.members.find((m) => m.username === 'ro2_b')?.isAdmin).toBe(false);
    expect(n2.message).toBe('You are no longer an admin of RO2 group');
  });

  test('RO3: plain member delete needs a claim; the relay overrides false claims', async () => {
    const [a, b, c] = [createClient(port), createClient(port), createClient(port)];
    clients.push(a, b, c);
    await Promise.all([connect(a), connect(b), connect(c)]);
    await Promise.all([join(a, 'ro3_a'), join(b, 'ro3_b'), join(c, 'ro3_c')]);
    const group = await createGroup(a, 'RO3 group', ['ro3_b', 'ro3_c']);

    // b sends a message; the relay now remembers b as its author.
    const msgId = uuid(0x21);
    const sent = waitEvent<{ id: string }>(b, EVENTS.SERVER.GROUP_MESSAGE);
    b.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: msgId,
      groupId: group.groupId,
      ciphertexts: [{ to: 'ro3_a', ciphertext: 'x', iv: 'y' }],
    });
    await sent;

    // No claim at all: rejected for a plain member.
    const noClaim = waitEvent<MessageRejectedPayload>(c, EVENTS.SERVER.MESSAGE_REJECTED);
    c.emit(EVENTS.CLIENT.MESSAGE_DELETE, { groupId: group.groupId, targetId: msgId });
    expect((await noClaim).reason).toBe('Only the author or a moderator can delete this message');

    // False claim on a message the relay remembers: ground truth wins.
    const falseClaim = waitEvent<MessageRejectedPayload>(c, EVENTS.SERVER.MESSAGE_REJECTED);
    c.emit(EVENTS.CLIENT.MESSAGE_DELETE, {
      groupId: group.groupId,
      targetId: msgId,
      from: 'ro3_c',
    });
    expect((await falseClaim).reason).toBe(
      'Only the author or a moderator can delete this message',
    );

    // Honest claim on their own known message: fans out, sender excluded.
    const forA = waitEvent<MessageDeletedPayload>(a, EVENTS.SERVER.MESSAGE_DELETED);
    const forC = waitEvent<MessageDeletedPayload>(c, EVENTS.SERVER.MESSAGE_DELETED);
    let bSaw = false;
    b.on(EVENTS.SERVER.MESSAGE_DELETED, () => {
      bSaw = true;
    });
    b.emit(EVENTS.CLIENT.MESSAGE_DELETE, {
      groupId: group.groupId,
      targetId: msgId,
      from: 'ro3_b',
    });
    const [dA, dC] = await Promise.all([forA, forC]);
    expect(dA.targetId).toBe(msgId);
    expect(dC.groupId).toBe(group.groupId);
    await delay(150);
    expect(bSaw).toBe(false);
  });
});

describe('Item 12.3 — announce channel', () => {
  test('AN1: only owner/admin post and toggle when announce mode is on', async () => {
    const [a, b] = await twoUsers('an1');
    const group = await createGroup(a, 'AN1 group', ['an1_b']);

    // Toggle broadcast: every member gets the full snapshot with the flag.
    // b was a member at creation, so its inbox may still hold the stale
    // creation snapshot (announceOnly false) — wait for the flagged one.
    const snapB = waitEventWhere<GroupInfo>(
      b,
      EVENTS.SERVER.GROUP_CREATED,
      (g) => g.announceOnly === true,
    );
    a.emit(EVENTS.CLIENT.GROUP_ANNOUNCE_SET, { groupId: group.groupId, enabled: true });
    expect((await snapB).announceOnly).toBe(true);

    // A plain member cannot post.
    const rejected = waitEvent<MessageRejectedPayload>(b, EVENTS.SERVER.MESSAGE_REJECTED);
    b.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: uuid(0x31),
      groupId: group.groupId,
      ciphertexts: [{ to: 'an1_a', ciphertext: 'x', iv: 'y' }],
    });
    expect((await rejected).reason).toBe('Only admins can post announcements');

    // The owner can.
    const gotMessage = waitEvent<{ id: string }>(b, EVENTS.SERVER.GROUP_MESSAGE);
    a.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: uuid(0x32),
      groupId: group.groupId,
      ciphertexts: [{ to: 'an1_b', ciphertext: 'x', iv: 'y' }],
    });
    await gotMessage;

    // A plain member cannot toggle the mode.
    const toggleDenied = waitEvent<ErrorPayload>(b, EVENTS.SERVER.ERROR);
    b.emit(EVENTS.CLIENT.GROUP_ANNOUNCE_SET, { groupId: group.groupId, enabled: false });
    expect((await toggleDenied).message).toBe('Only admins can change group settings');

    // Owner turns it off; the member can post again.
    const snapBack = waitEvent<GroupInfo>(b, EVENTS.SERVER.GROUP_CREATED);
    a.emit(EVENTS.CLIENT.GROUP_ANNOUNCE_SET, { groupId: group.groupId, enabled: false });
    expect((await snapBack).announceOnly).toBe(false);
    const posted = waitEvent<{ id: string }>(a, EVENTS.SERVER.GROUP_MESSAGE);
    b.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
      id: uuid(0x33),
      groupId: group.groupId,
      ciphertexts: [{ to: 'an1_a', ciphertext: 'x', iv: 'y' }],
    });
    await posted;
  });
});

describe('Item 12.3 — polls v2 relay shapes', () => {
  test('PV1: single, multi and ranked ballots relay; mixed or invalid rejected', async () => {
    const [a, b] = await twoUsers('pv1');
    const group = await createGroup(a, 'PV1 group', ['pv1_b']);
    const pollId = uuid(0x41);

    // Single option (unchanged shape).
    const single = waitEvent<PollVotedPayload>(a, EVENTS.SERVER.POLL_VOTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      option: 2,
    });
    expect((await single).option).toBe(2);

    // Multi-choice set.
    const multi = waitEvent<PollVotedPayload>(a, EVENTS.SERVER.POLL_VOTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      options: [0, 2],
    });
    expect((await multi).options).toEqual([0, 2]);

    // Ranked partial permutation.
    const ranked = waitEvent<PollVotedPayload>(a, EVENTS.SERVER.POLL_VOTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      order: [2, 0, 1],
    });
    expect((await ranked).order).toEqual([2, 0, 1]);

    // Exactly one ballot shape: mixed rejected.
    const mixed = waitEvent<MessageRejectedPayload>(b, EVENTS.SERVER.MESSAGE_REJECTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      option: 1,
      options: [0],
    });
    expect((await mixed).reason).toContain('exactly one');

    // Duplicates rejected.
    const dupes = waitEvent<MessageRejectedPayload>(b, EVENTS.SERVER.MESSAGE_REJECTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      options: [0, 0],
    });
    expect((await dupes).reason).toContain('distinct');

    // Out-of-range rejected.
    const outOfRange = waitEvent<MessageRejectedPayload>(b, EVENTS.SERVER.MESSAGE_REJECTED);
    b.emit(EVENTS.CLIENT.POLL_VOTE, {
      groupId: group.groupId,
      pollId,
      option: 10,
    });
    await outOfRange;
  });
});

describe('Item 12.4 — hashed abuse mailbox', () => {
  test('RP1: reports store a salted hash only and ack generically', async () => {
    const [a] = await twoUsers('rp1');
    const acked = waitEvent<ReportAckedPayload>(a, EVENTS.SERVER.REPORT_ACKED);
    a.emit(EVENTS.CLIENT.REPORT_SEND, {
      kind: 'user',
      target: 'rp1_victim_user',
      reason: 'spam',
    });
    expect((await acked).ok).toBe(true);

    const rows = abuseReportStore.all();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    // The row is exactly {id, hash, timestamp}: 43-char base64url sha256
    // and no plaintext target or reporter anywhere in it.
    expect(Object.keys(row).sort()).toEqual(['created_at', 'id', 'report_hash']);
    expect(row.report_hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(row)).not.toContain('rp1_victim_user');

    // Reason enum enforced (no free text on the wire).
    const invalid = waitEvent<ErrorPayload>(a, EVENTS.SERVER.ERROR);
    a.emit(EVENTS.CLIENT.REPORT_SEND, {
      kind: 'user',
      target: 'rp1_victim_user',
      reason: 'because-i-said-so',
    });
    await invalid;
  });

  test('RP2: report budget trips at the sixth report per hour', async () => {
    const solo = createClient(port);
    clients.push(solo);
    await connect(solo);
    await join(solo, 'rp2_solo');

    for (let i = 0; i < 5; i += 1) {
      const acked = waitEvent<ReportAckedPayload>(solo, EVENTS.SERVER.REPORT_ACKED);
      solo.emit(EVENTS.CLIENT.REPORT_SEND, {
        kind: 'message',
        target: 'rp2_target',
        reason: 'abuse',
      });
      await acked;
    }
    const limited = waitEvent<ErrorPayload>(solo, EVENTS.SERVER.ERROR);
    solo.emit(EVENTS.CLIENT.REPORT_SEND, {
      kind: 'message',
      target: 'rp2_target',
      reason: 'abuse',
    });
    expect((await limited).message).toBe('Rate limit exceeded');
  });
});
