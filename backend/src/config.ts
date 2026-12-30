import { CONSTANTS } from './types';

type LivekitConfig = {
  readonly livekitUrl: string | null;
  readonly livekitApiKey: string | null;
  readonly livekitApiSecret: string | null;
};

type PersistenceConfig = {
  readonly persistenceEnabled: boolean;
  readonly persistentDefault: boolean;
  readonly allowDmPersistence: boolean;
  readonly allowGroupPersistence: boolean;
  readonly maxMessagesPerRoom: number;
  readonly maxMediaBytesTotal: number;
  readonly maxFileBytes: number;
  readonly maxRoomMediaBytes: number;
  readonly mediaDir: string;
  readonly wipeOnStartup: boolean;
  readonly persistentMedia: boolean;
};

type Config = LivekitConfig &
  PersistenceConfig & {
    readonly port: number;
    readonly corsOrigins: readonly string[];
    readonly logLevel: string;
    readonly dbPath: string;
    readonly pingInterval: number;
    readonly pingTimeout: number;
    readonly tlsCertFile: string | null;
    readonly tlsKeyFile: string | null;
  };

const DEFAULTS = {
  port: 3000,
  corsOrigins: ['*'] as const,
  logLevel: 'info',
  dbPath: './chat.db',
  pingInterval: 25_000,
  pingTimeout: 20_000,
} as const;

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') {
    return DEFAULTS.port;
  }
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT: ${value}`);
  }
  return parsed;
}

function parseCorsOrigins(value: string | undefined): readonly string[] {
  if (value === undefined || value.trim() === '') {
    return DEFAULTS.corsOrigins;
  }
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

function parsePositiveInt(value: string | undefined, defaultVal: number, name: string): number {
  if (value === undefined || value === '') {
    return defaultVal;
  }
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1000) {
    throw new Error(`Invalid ${name}: ${value}`);
  }
  return parsed;
}

// Size/count caps: NaN or a negative value would silently disable the
// limit (or break comparisons), so reject them loudly instead. Number()
// (not parseInt) so trailing garbage like "12.5x" is rejected too.
function parseNonNegativeInt(value: string | undefined, defaultVal: number, name: string): number {
  if (value === undefined || value === '') {
    return defaultVal;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${name}: ${value}`);
  }
  return parsed;
}

function parseTlsFiles(
  certRaw: string | undefined,
  keyRaw: string | undefined,
): { readonly tlsCertFile: string | null; readonly tlsKeyFile: string | null } {
  const cert = certRaw?.trim() ?? '';
  const key = keyRaw?.trim() ?? '';
  if (cert === '' && key === '') {
    return { tlsCertFile: null, tlsKeyFile: null };
  }
  if (cert === '' || key === '') {
    throw new Error('TLS_CERT_FILE and TLS_KEY_FILE must be set together');
  }
  return { tlsCertFile: cert, tlsKeyFile: key };
}

// Blank values are treated as unset so an empty env var disables SFU calls
// instead of producing an unusable token endpoint.
function parseOptionalString(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

function parseBool(value: string | undefined, defaultVal: boolean): boolean {
  if (value === undefined || value === '') return defaultVal;
  const v = value.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw new Error(`Invalid boolean: ${value}`);
}

function createConfig(env: typeof process.env = process.env): Config {
  const portRaw = env['PORT'];
  const corsOriginsRaw = env['CORS_ORIGINS'];
  const logLevelRaw = env['LOG_LEVEL'];
  const pingIntervalRaw = env['PING_INTERVAL'];
  const pingTimeoutRaw = env['PING_TIMEOUT'];
  const dbPathRaw = env['DB_PATH'];
  const tlsCertRaw = env['TLS_CERT_FILE'];
  const tlsKeyRaw = env['TLS_KEY_FILE'];
  const livekitUrlRaw = env['LIVEKIT_URL'];
  const livekitApiKeyRaw = env['LIVEKIT_API_KEY'];
  const livekitApiSecretRaw = env['LIVEKIT_API_SECRET'];
  const persistenceEnabledRaw = env['PERSISTENCE_ENABLED'];
  const persistentDefaultRaw = env['PERSISTENT_DEFAULT'];
  const allowDmPersistenceRaw = env['ALLOW_DM_PERSISTENCE'];
  const allowGroupPersistenceRaw = env['ALLOW_GROUP_PERSISTENCE'];
  const maxMessagesPerRoomRaw = env['MAX_MESSAGES_PER_ROOM'];
  const maxMediaBytesTotalRaw = env['MAX_MEDIA_BYTES_TOTAL'];
  const maxFileBytesRaw = env['MAX_FILE_BYTES'];
  const maxRoomMediaBytesRaw = env['MAX_ROOM_MEDIA_BYTES'];
  const mediaDirRaw = env['MEDIA_DIR'];
  const wipeOnStartupRaw = env['WIPE_ON_STARTUP'];
  const persistentMediaRaw = env['PERSISTENT_MEDIA'];

  const port = parsePort(portRaw);
  const corsOrigins = parseCorsOrigins(corsOriginsRaw);
  const logLevel = logLevelRaw ?? DEFAULTS.logLevel;
  const dbPath = dbPathRaw ?? DEFAULTS.dbPath;
  const pingInterval = parsePositiveInt(pingIntervalRaw, DEFAULTS.pingInterval, 'PING_INTERVAL');
  const pingTimeout = parsePositiveInt(pingTimeoutRaw, DEFAULTS.pingTimeout, 'PING_TIMEOUT');
  const tls = parseTlsFiles(tlsCertRaw, tlsKeyRaw);

  const persistenceEnabled = parseBool(persistenceEnabledRaw, false);
  const persistentDefault = parseBool(persistentDefaultRaw, false);
  const allowDmPersistence = parseBool(allowDmPersistenceRaw, false);
  const allowGroupPersistence = parseBool(allowGroupPersistenceRaw, persistenceEnabled);
  const maxMessagesPerRoom = parseNonNegativeInt(
    maxMessagesPerRoomRaw,
    10000,
    'MAX_MESSAGES_PER_ROOM',
  );
  const maxMediaBytesTotal = parseNonNegativeInt(
    maxMediaBytesTotalRaw,
    CONSTANTS.MAX_MEDIA_TOTAL_BYTES,
    'MAX_MEDIA_BYTES_TOTAL',
  );
  const maxFileBytes = parseNonNegativeInt(
    maxFileBytesRaw,
    CONSTANTS.MAX_FILE_BYTES,
    'MAX_FILE_BYTES',
  );
  const maxRoomMediaBytes = parseNonNegativeInt(
    maxRoomMediaBytesRaw,
    CONSTANTS.MAX_ROOM_MEDIA_BYTES,
    'MAX_ROOM_MEDIA_BYTES',
  );
  const mediaDir = (mediaDirRaw ?? '').trim() || './media';
  const wipeOnStartup = parseBool(wipeOnStartupRaw, false);
  const persistentMedia = parseBool(persistentMediaRaw, persistenceEnabled);

  return Object.freeze({
    port,
    corsOrigins,
    logLevel,
    pingInterval,
    pingTimeout,
    dbPath,
    tlsCertFile: tls.tlsCertFile,
    tlsKeyFile: tls.tlsKeyFile,
    livekitUrl: parseOptionalString(livekitUrlRaw),
    livekitApiKey: parseOptionalString(livekitApiKeyRaw),
    livekitApiSecret: parseOptionalString(livekitApiSecretRaw),
    persistenceEnabled,
    persistentDefault,
    allowDmPersistence,
    allowGroupPersistence,
    maxMessagesPerRoom,
    maxMediaBytesTotal,
    maxFileBytes,
    maxRoomMediaBytes,
    mediaDir,
    wipeOnStartup,
    persistentMedia,
  });
}

const config = createConfig();

export type { Config, LivekitConfig };
export { config, createConfig };
