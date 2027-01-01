import { Database } from 'bun:sqlite';
import { Server as Engine } from '@socket.io/bun-engine';
import { Server } from 'socket.io';
import { AbuseReportStore } from './abuse-report-store';
import { AccountStore } from './account-store';
import { config } from './config';
import { DeviceStore } from './devices';
import { DmSettingsStore } from './dm-settings-store';
import { GroupInviteStore } from './group-invite-store';
import { GroupStore } from './group-store';
import { KickVoteStore } from './kick-vote-store';
import { logger } from './logger';
import { MediaAuth } from './media-auth';
import { createMediaHttpHandler } from './media-http';
import { MediaStore } from './media-store';
import { MessageStore } from './message-store';
import { NotificationPrefsStore } from './notification-prefs-store';
import { OfflineMessageStore } from './offline-message-store';
import { PersistentMessageStore } from './persistent-message-store';
import { ProfileStore } from './profile-store';
import { providerFromEnv } from './push';
import { RateLimiterRegistry } from './rate-limiter';
import { createServer } from './server';
import { StarredStore } from './starred-store';
import { TombstoneStore } from './tombstone-store';
import type { ClientToServerEvents, ServerToClientEvents } from './types';
import { CONSTANTS, GroupId, UserId } from './types';
import { UploadSessionStore } from './upload-session-store';
import { UserDirectory } from './user-directory';
import { UserRegistry } from './user-registry';

const io = new Server<ClientToServerEvents, ServerToClientEvents>();
// `['*']` must stay the wildcard string: the engine treats an array as a list
// of literal origins and would reject every request.
const corsOrigin = config.corsOrigins.includes('*') ? '*' : [...config.corsOrigins];
const engine = new Engine({
  path: '/socket.io/',
  pingInterval: config.pingInterval,
  pingTimeout: config.pingTimeout,
  maxHttpBufferSize: 4 * 1024 * 1024,
  cors: { origin: corsOrigin },
});

io.bind(engine);

const userRegistry = new UserRegistry();
const rateLimiters = new RateLimiterRegistry();
const db = new Database(config.dbPath);
const accountStore = new AccountStore(db);
const userDirectory = new UserDirectory(db);
const groupStore = new GroupStore({ db });
const groupInviteStore = new GroupInviteStore();
// Item 12.4: abuse rows are salted hashes only; 90-day retention sweep.
const abuseReportStore = new AbuseReportStore(db);
abuseReportStore.pruneOlderThan(90 * 24 * 60 * 60 * 1000);
const kickVoteStore = new KickVoteStore();
const mediaDiskDir = process.env['MEDIA_DISK_DIR'];
const mediaStore = new MediaStore({
  maxFileBytes: config.maxFileBytes + 16,
  maxTotalBytes: config.maxMediaBytesTotal,
  maxRoomBytes: config.maxRoomMediaBytes,
  wipeOnStartup: process.env['MEDIA_WIPE_ON_STARTUP'] === '1',
  ...(mediaDiskDir === undefined ? {} : { diskDir: mediaDiskDir }),
});
const mediaAuth = new MediaAuth();
const uploadSessions = new UploadSessionStore();
const profileStore = new ProfileStore();
const dmSettingsStore = new DmSettingsStore();
const messageStore = new MessageStore(db);
const offlineMessageStore = new OfflineMessageStore(db);
const starredStore = new StarredStore(db);
const notificationPrefsStore = new NotificationPrefsStore(db);
const deviceStore = new DeviceStore(db);
const persistentMessageStore = config.persistenceEnabled
  ? new PersistentMessageStore(db, config.mediaDir, config.maxMessagesPerRoom)
  : null;
const tombstoneStore = new TombstoneStore();
const mediaRateLimiters = new RateLimiterRegistry();
// Room claims (item 11.4): the socket layer owns membership + persistence,
// the HTTP layer only asks. Unverified claims fail closed (403).
const resolveRoom = (
  room: string,
  userId: string,
): { ok: true; persistent: boolean } | { ok: false } =>
  groupStore.isMember(GroupId(room), UserId(userId))
    ? { ok: true, persistent: persistentMessageStore?.isPersistent(room) ?? false }
    : { ok: false };
const mediaHttp = createMediaHttpHandler(
  mediaStore,
  mediaAuth,
  mediaRateLimiters,
  config.corsOrigins,
  logger,
  {
    maxUploadBytes: config.maxFileBytes,
    chunked: true,
    sessions: uploadSessions,
    resolveRoom,
  },
);

// Avatars share the media auth token and rate limiters but get their own
// store: 30-day TTL, 128 KiB per blob, derived disk dir (AVATAR_DISK_DIR or
// <MEDIA_DISK_DIR>/avatars). Bytes stay opaque ciphertext; no envelope or
// profile knowledge exists here (spec: item 10.1).
const avatarDiskDir =
  process.env['AVATAR_DISK_DIR'] ??
  (mediaDiskDir === undefined ? undefined : `${mediaDiskDir}/avatars`);
const avatarStore = new MediaStore({
  ttlMs: CONSTANTS.AVATAR_TTL_MS,
  maxFileBytes: CONSTANTS.MAX_AVATAR_BYTES + 16,
  maxTotalBytes: CONSTANTS.AVATAR_TOTAL_BYTES,
  maxFiles: CONSTANTS.AVATAR_FILES,
  evictOnPressure: false,
  wipeOnStartup: process.env['MEDIA_WIPE_ON_STARTUP'] === '1',
  ...(avatarDiskDir === undefined ? {} : { diskDir: avatarDiskDir }),
});
const avatarHttp = createMediaHttpHandler(
  avatarStore,
  mediaAuth,
  mediaRateLimiters,
  config.corsOrigins,
  logger,
  {
    prefix: '/avatar/',
    maxUploadBytes: CONSTANTS.MAX_AVATAR_BYTES + 16,
    label: 'avatar',
  },
);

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
  persistentMessageStore,
  starredStore,
  notificationPrefsStore,
  groupInviteStore,
  abuseReportStore,
  logger,
  {
    livekitUrl: config.livekitUrl,
    livekitApiKey: config.livekitApiKey,
    livekitApiSecret: config.livekitApiSecret,
  },
  deviceStore,
  providerFromEnv(process.env, logger),
);

const handler = engine.handler();

const tls =
  config.tlsCertFile !== null && config.tlsKeyFile !== null
    ? { tls: { certFile: config.tlsCertFile, keyFile: config.tlsKeyFile } }
    : {};
const server = Bun.serve({
  port: config.port,
  hostname: process.env['HOST'] ?? '0.0.0.0',
  ...tls,
  idleTimeout: Math.ceil(config.pingInterval / 1000) + 5,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ status: 'ok', uptime: process.uptime() }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname.startsWith('/media')) {
      return mediaHttp(req);
    }
    if (url.pathname.startsWith('/avatar')) {
      return avatarHttp(req);
    }
    return handler.fetch(req, srv);
  },
  websocket: handler.websocket,
});

logger.info({ port: server.port, tls: config.tlsCertFile !== null }, 'server started');

function shutdown(): void {
  logger.info('shutting down');
  io.close();
  userRegistry.destroy();
  kickVoteStore.destroy();
  rateLimiters.destroy();
  accountStore.destroy();
  groupStore.destroy();
  mediaStore.destroy();
  avatarStore.destroy();
  uploadSessions.destroy();
  mediaAuth.destroy();
  profileStore.destroy();
  dmSettingsStore.destroy();
  tombstoneStore.destroy();
  mediaRateLimiters.destroy();
  server.stop(true);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
