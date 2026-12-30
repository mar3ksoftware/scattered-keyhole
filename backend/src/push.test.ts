import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import pino from 'pino';
import { DeviceStore } from './devices';
import { NotificationPrefsStore } from './notification-prefs-store';
import {
  FcmPushProvider,
  NoopPushProvider,
  PUSH_BODY,
  PUSH_TITLE,
  PushNotifier,
  type PushProvider,
  providerFromEnv,
} from './push';

const logger = pino({ level: 'silent' });

// Sentinel message data — if ANY of this ever reaches a push request, the
// zero-content gate fails.
const SENTINEL = {
  from: 'sentinel_from_user',
  to: 'sentinel_to_user',
  ciphertext: 'SENTINEL_CIPHERTEXT_DO_NOT_LEAK_0123456789',
  messageId: 'SENTINEL-MSG-ID',
};

class CapturingProvider implements PushProvider {
  readonly name = 'capture';
  readonly sends: { token: string; title: string; body: string }[] = [];

  async send(token: string, title: string, body: string): Promise<void> {
    this.sends.push({ token, title, body });
  }
}

function makeStore(): { db: Database; devices: DeviceStore; prefs: NotificationPrefsStore } {
  const db = new Database(':memory:');
  const devices = new DeviceStore(db);
  const prefs = new NotificationPrefsStore(db);
  return { db, devices, prefs };
}

function seedDevice(
  devices: DeviceStore,
  userId: string,
  deviceId: string,
  opts: { token?: string; enabled?: boolean } = {},
): void {
  devices.upsertSelf(userId, `user_${userId}`, deviceId, 'Test phone');
  if (opts.token !== undefined) {
    devices.registerPushToken(userId, deviceId, opts.token, 'fcm');
    devices.setPushEnabled(userId, deviceId, opts.enabled ?? true);
  }
}

function makeNotifier(
  devices: DeviceStore,
  prefs: NotificationPrefsStore | null,
  provider: PushProvider,
  connected: ReadonlySet<string> = new Set(),
): PushNotifier {
  return new PushNotifier({
    devices,
    prefs,
    provider,
    connectedDeviceIds: () => connected,
    logger,
  });
}

async function settle(notifier: PushNotifier): Promise<void> {
  await Promise.all([...notifier.pending]);
}

const stores: { db: Database; devices: DeviceStore }[] = [];
afterEach(() => {
  for (const s of stores) {
    s.devices.destroy();
  }
  stores.length = 0;
});

describe('zero-content gate', () => {
  test('notifier passes ONLY the fixed title/body for a sentinel DM', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_phone', { token: 'token_u1_phone' });
    seedDevice(devices, 'u1', 'dev_tablet', { token: 'token_u1_tablet' });

    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    notifier.notifyDm('u1', SENTINEL.from);
    await settle(notifier);

    expect(provider.sends).toHaveLength(2);
    for (const send of provider.sends) {
      expect(send.title).toBe('Scattered Keyhole');
      expect(send.body).toBe('New message');
      // Only the fixed strings may carry content — the whole per-send
      // payload minus the routing token must be content-free.
      const fixed = JSON.stringify({ title: send.title, body: send.body });
      expect(fixed).not.toContain('SENTINEL');
      expect(fixed).not.toContain('sentinel');
      expect(fixed).not.toContain('alice');
      expect(fixed).not.toContain('u1');
    }
    // Tokens are the only per-device datum allowed on the wire.
    const tokens = provider.sends.map((s) => s.token).sort();
    expect(tokens).toEqual(['token_u1_phone', 'token_u1_tablet']);
  });

  test('FCM v1 request body carries fixed strings + token, nothing else', async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      requests.push({ url, init });
      if (url.endsWith('/token')) {
        return new Response(JSON.stringify({ access_token: 'atk-123', expires_in: 3600 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ name: 'projects/p/messages/1' }), { status: 200 });
    };

    // Real service-account key so the JWT signature step actually runs.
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
    const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----`;

    const provider = new FcmPushProvider({
      projectId: 'proj-test',
      clientEmail: 'sa@proj-test.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      endpoint: 'https://fcm.sink.test',
      fetchImpl,
      now: () => 1_700_000_000_000,
      logger,
    });

    await provider.send('fcm-token-abc', PUSH_TITLE, PUSH_BODY);

    // 1) token exchange
    const tokenReq = requests.find((r) => r.url.endsWith('/token'));
    expect(tokenReq).toBeDefined();
    expect(tokenReq?.url).toBe('https://fcm.sink.test/token');
    const assertion = new URLSearchParams(String(tokenReq?.init?.body)).get('assertion');
    expect(assertion).not.toBeNull();
    const parts = String(assertion).split('.');
    expect(parts).toHaveLength(3);
    const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(claims['iss']).toBe('sa@proj-test.iam.gserviceaccount.com');
    expect(claims['scope']).toContain('firebase.messaging');

    // 2) messages:send — exact shape, zero content
    const sendReq = requests.find((r) => r.url.includes('messages:send'));
    expect(sendReq).toBeDefined();
    expect(sendReq?.url).toBe('https://fcm.sink.test/v1/projects/proj-test/messages:send');
    expect(sendReq?.init?.method).toBe('POST');
    const headers = sendReq?.init?.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer atk-123');
    const body = String(sendReq?.init?.body);
    const parsed = JSON.parse(body) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(['message']);
    const message = parsed['message'] as Record<string, unknown>;
    expect(Object.keys(message).sort()).toEqual(['android', 'notification', 'token']);
    expect(message['token']).toBe('fcm-token-abc');
    expect(message['notification']).toEqual({ title: PUSH_TITLE, body: PUSH_BODY });
    expect(message['android']).toEqual({ priority: 'high' });
    // The whole serialized request must contain none of the message data.
    expect(body).not.toContain('SENTINEL');
    expect(body).not.toContain('sentinel');
  });
});

describe('push decision table', () => {
  test('DM to offline device → push with fixed strings', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a' });
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    notifier.notifyDm('u1', 'alice');
    await settle(notifier);

    expect(provider.sends).toEqual([{ token: 'tok_a', title: PUSH_TITLE, body: PUSH_BODY }]);
  });

  test('muted DM → no push; mention_only DM → still pushes', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a' });
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    prefs.set('u1', 'dm:noisy', true, false);
    notifier.notifyDm('u1', 'noisy');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);

    // mention_only only governs GROUP pushes; DMs remain deliverable.
    prefs.set('u1', 'dm:quiet', false, true);
    notifier.notifyDm('u1', 'quiet');
    await settle(notifier);
    expect(provider.sends).toHaveLength(1);
  });

  test('group: muted or mention_only → no push; default → push', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a' });
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    prefs.set('u1', 'group:g1', true, false);
    notifier.notifyGroupMember('u1', 'g1');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);

    prefs.set('u1', 'group:g2', false, true);
    notifier.notifyGroupMember('u1', 'g2');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);

    prefs.set('u1', 'group:g3', false, false);
    notifier.notifyGroupMember('u1', 'g3');
    await settle(notifier);
    expect(provider.sends).toHaveLength(1);
  });

  test('connected device is excluded; the OTHER offline device still pushes', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_online', { token: 'tok_online' });
    seedDevice(devices, 'u1', 'dev_offline', { token: 'tok_offline' });
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider, new Set(['dev_online']));

    notifier.notifyDm('u1', 'alice');
    await settle(notifier);

    expect(provider.sends.map((s) => s.token)).toEqual(['tok_offline']);
  });

  test('disabled toggle → no push; re-enabled → push', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a', enabled: false });
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    notifier.notifyDm('u1', 'alice');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);

    devices.setPushEnabled('u1', 'dev_a', true);
    notifier.notifyDm('u1', 'alice');
    await settle(notifier);
    expect(provider.sends).toHaveLength(1);
  });

  test('revoked device never pushes', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a' });
    devices.revoke('u1', 'dev_a');
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    notifier.notifyDm('u1', 'alice');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);
  });

  test('no token registered → no push', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a');
    const provider = new CapturingProvider();
    const notifier = makeNotifier(devices, prefs, provider);

    notifier.notifyDm('u1', 'alice');
    await settle(notifier);
    expect(provider.sends).toHaveLength(0);
  });

  test('noop provider (unconfigured) never throws', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_a', { token: 'tok_a' });
    const notifier = makeNotifier(devices, prefs, new NoopPushProvider(logger));

    notifier.notifyDm('u1', 'alice');
    await settle(notifier); // must not reject
  });

  test('dead token (UNREGISTERED) is cleared; other errors keep the token', async () => {
    const { db, devices, prefs } = makeStore();
    stores.push({ db, devices });
    seedDevice(devices, 'u1', 'dev_dead', { token: 'tok_dead' });
    seedDevice(devices, 'u1', 'dev_flaky', { token: 'tok_flaky' });

    const failing: PushProvider = {
      name: 'failing',
      async send(token: string): Promise<void> {
        const err = new Error('boom') as Error & { fcmStatus?: string };
        err.fcmStatus = token === 'tok_dead' ? 'UNREGISTERED' : 'SERVER_UNAVAILABLE';
        throw err;
      },
    };
    const notifier = makeNotifier(devices, prefs, failing);
    notifier.notifyDm('u1', 'alice');
    await settle(notifier);

    const dead = devices.get('u1', 'dev_dead');
    const flaky = devices.get('u1', 'dev_flaky');
    expect(dead?.pushToken).toBeNull();
    expect(flaky?.pushToken).toBe('tok_flaky');
  });
});

describe('providerFromEnv', () => {
  test('no env → noop; full env → fcm with endpoint override', () => {
    const noop = providerFromEnv({}, logger);
    expect(noop.name).toBe('noop');

    const fcm = providerFromEnv(
      {
        FCM_PROJECT_ID: 'p',
        FCM_CLIENT_EMAIL: 'e@p.iam.gserviceaccount.com',
        FCM_PRIVATE_KEY: 'k',
        FCM_ENDPOINT: 'http://127.0.0.1:9999',
      },
      logger,
    );
    expect(fcm.name).toBe('fcm');
  });

  test('partial env falls back to noop (never a half-configured fcm)', () => {
    const partial = providerFromEnv({ FCM_PROJECT_ID: 'p' }, logger);
    expect(partial.name).toBe('noop');
  });

  test('blank values count as unset, not as configured', () => {
    // `FCM_PRIVATE_KEY=` left in .env must not build a client that can
    // never authenticate — fall back to noop.
    const blank = providerFromEnv(
      {
        FCM_PROJECT_ID: 'p',
        FCM_CLIENT_EMAIL: 'e@p.iam.gserviceaccount.com',
        FCM_PRIVATE_KEY: '  ',
      },
      logger,
    );
    expect(blank.name).toBe('noop');
  });
});
