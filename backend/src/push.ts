import type { Logger } from 'pino';
import type { DeviceRow, DeviceStore } from './devices';
import type { NotificationPrefsStore } from './notification-prefs-store';

// ── Item 14.1: push with ZERO content ──────────────────────────────────
//
// Every push carries exactly two fixed strings — title and body — and
// nothing else: no sender, no conversation, no message id, no ciphertext.
// The gate in push.test.ts asserts the serialized provider request for a
// sentinel message contains none of the message's data.

export const PUSH_TITLE = 'Scattered Keyhole';
export const PUSH_BODY = 'New message';

export interface PushProvider {
  readonly name: string;
  // Resolves when the provider accepted (or deliberately skipped) the
  // send; rejects on transport/protocol failure.
  send(token: string, title: string, body: string): Promise<void>;
}

export class NoopPushProvider implements PushProvider {
  readonly name = 'noop';
  #logged = false;
  readonly #logger: Logger | undefined;

  constructor(logger?: Logger) {
    this.#logger = logger;
  }

  async send(): Promise<void> {
    if (!this.#logged) {
      this.#logged = true;
      this.#logger?.info('push disabled — no provider configured');
    }
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type FcmConfig = {
  readonly projectId: string;
  readonly clientEmail: string;
  // PKCS8 PEM (newlines may arrive escaped as \n).
  readonly privateKey: string;
  readonly endpoint?: string; // test/sink override, default googleapis
  readonly fetchImpl?: FetchLike;
  readonly now?: () => number;
  readonly logger?: Logger;
};

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signRs256(privateKeyPem: string, data: string): Promise<string> {
  const der = Buffer.from(
    privateKeyPem
      .replace(/-----BEGIN [A-Z ]+-----/g, '')
      .replace(/-----END [A-Z ]+-----/g, '')
      .replace(/\\n/g, '')
      .replace(/\s+/g, ''),
    'base64',
  );
  const key = await crypto.subtle.importKey(
    'pkcs8',
    new Uint8Array(der),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(data));
  return b64url(sig);
}

// FCM HTTP v1: service-account JWT (RS256) → access token → messages:send.
// The request body is built ONLY from the fixed strings + the routing token.
export class FcmPushProvider implements PushProvider {
  readonly name = 'fcm';
  readonly #cfg: FcmConfig;
  readonly #fetch: FetchLike;
  readonly #now: () => number;
  #accessToken: string | undefined;
  #tokenExpiresAt = 0;

  constructor(cfg: FcmConfig) {
    this.#cfg = cfg;
    this.#fetch = cfg.fetchImpl ?? ((input, init) => fetch(input, init));
    this.#now = cfg.now ?? Date.now;
  }

  async send(token: string, title: string, body: string): Promise<void> {
    const accessToken = await this.#getAccessToken();
    const endpoint = this.#cfg.endpoint ?? 'https://fcm.googleapis.com';
    const res = await this.#fetch(`${endpoint}/v1/projects/${this.#cfg.projectId}/messages:send`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          android: { priority: 'high' },
        },
      }),
    });
    if (!res.ok) {
      let status = 'unknown';
      try {
        const parsed = (await res.json()) as { error?: { status?: string } };
        status = parsed.error?.status ?? String(res.status);
      } catch {
        status = String(res.status);
      }
      const err = new Error(`fcm_send_failed:${status}`);
      (err as Error & { fcmStatus?: string }).fcmStatus = status;
      throw err;
    }
  }

  async #getAccessToken(): Promise<string> {
    if (this.#accessToken !== undefined && this.#now() < this.#tokenExpiresAt - 60_000) {
      return this.#accessToken;
    }
    const nowSec = Math.floor(this.#now() / 1000);
    const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claims = b64url(
      new TextEncoder().encode(
        JSON.stringify({
          iss: this.#cfg.clientEmail,
          scope: 'https://www.googleapis.com/auth/firebase.messaging',
          aud: 'https://oauth2.googleapis.com/token',
          iat: nowSec,
          exp: nowSec + 3600,
        }),
      ),
    );
    const unsigned = `${header}.${claims}`;
    const signature = await signRs256(this.#cfg.privateKey, unsigned);
    const endpoint = this.#cfg.endpoint ?? 'https://oauth2.googleapis.com';
    const res = await this.#fetch(`${endpoint}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(`${unsigned}.${signature}`)}`,
    });
    if (!res.ok) {
      throw new Error(`fcm_token_exchange_failed:${String(res.status)}`);
    }
    const parsed = (await res.json()) as { access_token?: string; expires_in?: number };
    if (typeof parsed.access_token !== 'string') {
      throw new Error('fcm_token_exchange_failed:malformed');
    }
    this.#accessToken = parsed.access_token;
    this.#tokenExpiresAt = this.#now() + (parsed.expires_in ?? 3600) * 1000;
    return parsed.access_token;
  }
}

export function providerFromEnv(
  env: Record<string, string | undefined>,
  logger: Logger,
): PushProvider {
  // Blank counts as unset: `FCM_PRIVATE_KEY=` in .env must fall back to the
  // noop provider instead of building an FCM client that can never auth.
  const projectId = env['FCM_PROJECT_ID']?.trim() || undefined;
  const clientEmail = env['FCM_CLIENT_EMAIL']?.trim() || undefined;
  const privateKey = env['FCM_PRIVATE_KEY']?.trim() || undefined;
  const endpoint = env['FCM_ENDPOINT']?.trim() || undefined;
  if (projectId !== undefined && clientEmail !== undefined && privateKey !== undefined) {
    return new FcmPushProvider({
      projectId,
      clientEmail,
      privateKey,
      ...(endpoint !== undefined ? { endpoint } : {}),
      logger,
    });
  }
  return new NoopPushProvider(logger);
}

// ── Notifier: the push decision table (spec decision 7) ────────────────

export type PushDeps = {
  readonly devices: DeviceStore;
  readonly prefs: NotificationPrefsStore | null;
  readonly provider: PushProvider;
  // DeviceIds with a live socket for this user (anchor + side sessions).
  readonly connectedDeviceIds: (userId: string) => ReadonlySet<string>;
  readonly logger: Logger;
};

export class PushNotifier {
  readonly #deps: PushDeps;
  // Tests await in-flight sends; production fire-and-forgets.
  readonly pending = new Set<Promise<void>>();

  constructor(deps: PushDeps) {
    this.#deps = deps;
  }

  // DM: deliverable always (live room fan-out or the 500/30d queue).
  // conversationKey uses the RECIPIENT's view of the sender (dm:<sender>).
  notifyDm(recipientUserId: string, senderUsername: string): void {
    const key = `dm:${senderUsername}`;
    if (this.#muted(recipientUserId, key)) return;
    this.#fanOut(recipientUserId);
  }

  // Persistent group: stored + replayed, so an offline device will show it.
  // Ephemeral groups NEVER call this (nothing would be there to show).
  notifyGroupMember(memberUserId: string, groupId: string): void {
    const key = `group:${groupId}`;
    const pref = this.#deps.prefs?.get(memberUserId, key);
    if (pref?.muted === true) return;
    // mention_only: the server cannot see mentions (E2EE), so it stays
    // silent for group pushes; connected-device local notifs are untouched.
    if (pref?.mentionOnly === true) return;
    this.#fanOut(memberUserId);
  }

  #muted(userId: string, key: string): boolean {
    return this.#deps.prefs?.get(userId, key).muted === true;
  }

  #fanOut(userId: string): void {
    const targets = this.#deps.devices.pushTargets(userId);
    if (targets.length === 0) return;
    const connected = this.#deps.connectedDeviceIds(userId);
    for (const row of targets) {
      if (connected.has(row.deviceId)) continue;
      if (row.pushToken === null) continue;
      this.#send(row);
    }
  }

  #send(row: DeviceRow): void {
    const token = row.pushToken;
    if (token === null) return;
    const promise = this.#deps.provider
      .send(token, PUSH_TITLE, PUSH_BODY)
      .catch((err: unknown) => {
        const status = (err as { fcmStatus?: string } | undefined)?.fcmStatus;
        if (status === 'UNREGISTERED' || status === 'NOT_FOUND' || status === 'INVALID_ARGUMENT') {
          // Dead token: drop it so we stop wasting sends. Never log the token.
          this.#deps.devices.clearToken(row.userId, row.deviceId);
          this.#deps.logger.warn(
            { userId: row.userId, deviceId: row.deviceId, status },
            'push token cleared',
          );
          return;
        }
        this.#deps.logger.warn(
          { userId: row.userId, deviceId: row.deviceId, err: String(err) },
          'push send failed',
        );
      })
      .finally(() => {
        this.pending.delete(promise);
      });
    this.pending.add(promise);
  }
}
