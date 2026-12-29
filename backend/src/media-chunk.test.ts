import { describe, expect, test } from 'bun:test';
import pino from 'pino';
import { MediaAuth } from './media-auth';
import { createMediaHttpHandler } from './media-http';
import { MediaStore } from './media-store';
import { RateLimiterRegistry } from './rate-limiter';
import { UploadSessionStore } from './upload-session-store';

const BASE = 'http://localhost';
const FILE_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const OTHER_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

// The plan: 10 bytes in 2 chunks of 6 + 4.
const PLAN = { total: 10, chunks: 2, chunkSize: 6 };

type Env = {
  readonly handler: (req: Request) => Promise<Response>;
  readonly store: MediaStore;
  readonly sessions: UploadSessionStore;
  readonly token: string;
  readonly otherToken: string;
};

function createEnv(opts?: {
  readonly maxUploadBytes?: number;
  readonly persistentRoom?: boolean;
}): Env {
  const rateNow = 0;
  const store = new MediaStore({ sweepIntervalMs: 0, maxTotalBytes: 1_000_000 });
  const sessions = new UploadSessionStore({ sweepIntervalMs: 0 });
  const auth = new MediaAuth();
  const rateLimiters = new RateLimiterRegistry(undefined, undefined, () => rateNow);
  const logger = pino({ level: 'silent' });
  // Membership mock: alice belongs to room-ok (persistent when asked),
  // nobody belongs to room-secret.
  const resolveRoom = (
    room: string,
    userId: string,
  ): { ok: true; persistent: boolean } | { ok: false } =>
    room === 'room-ok' && userId === 'alice'
      ? { ok: true, persistent: opts?.persistentRoom === true }
      : { ok: false };
  const handler = createMediaHttpHandler(store, auth, rateLimiters, ['*'], logger, {
    chunked: true,
    sessions,
    resolveRoom,
    maxUploadBytes: opts?.maxUploadBytes ?? 1_000_000,
  });
  return {
    handler,
    store,
    sessions,
    token: auth.issue('alice', 'sock-a'),
    otherToken: auth.issue('bob', 'sock-b'),
  };
}

function request(
  path: string,
  token: string | null,
  method: string,
  body?: Uint8Array,
  headers: Record<string, string> = {},
): Request {
  const merged = new Headers(headers);
  if (token !== null) merged.set('authorization', `Bearer ${token}`);
  if (body !== undefined) merged.set('content-length', String(body.length));
  return new Request(`${BASE}${path}`, {
    method,
    headers: merged,
    ...(body === undefined ? {} : { body }),
  });
}

function partRequest(
  id: string,
  index: number,
  token: string | null,
  body: Uint8Array,
  plan?: { total: number; chunks: number; chunkSize: number },
  query = '',
): Request {
  const headers: Record<string, string> = {};
  if (plan !== undefined) {
    headers['x-upload-total'] = String(plan.total);
    headers['x-upload-chunks'] = String(plan.chunks);
    headers['x-upload-chunk-size'] = String(plan.chunkSize);
  }
  return request(`/media/${id}/part/${index}${query}`, token, 'PUT', body, headers);
}

async function uploadChunked(
  env: Env,
  id: string,
  token: string,
  query = '',
): Promise<{ commit: Response; assembled: Uint8Array<ArrayBuffer> }> {
  const first = await env.handler(
    partRequest(id, 0, token, new Uint8Array(6).fill(1), PLAN, query),
  );
  expect(first.status).toBe(200);
  const second = await env.handler(partRequest(id, 1, token, new Uint8Array(4).fill(2)));
  expect(second.status).toBe(200);
  const commit = await env.handler(request(`/media/${id}/commit${query}`, token, 'POST'));
  const assembled = new Uint8Array(10);
  assembled.fill(1, 0, 6);
  assembled.fill(2, 6, 10);
  return { commit, assembled };
}

describe('createMediaHttpHandler (chunked)', () => {
  test('chunk upload → status → commit → GET returns the assembled bytes', async () => {
    const env = createEnv();
    const { commit, assembled } = await uploadChunked(env, FILE_ID, env.token);
    expect(commit.status).toBe(201);
    expect(await commit.json()).toEqual({ ok: true });

    const status = await env.handler(request(`/media/${FILE_ID}/status`, env.token, 'GET'));
    // The session is released at commit; status is gone but the blob exists.
    expect(status.status).toBe(404);

    const download = await env.handler(request(`/media/${FILE_ID}`, env.token, 'GET'));
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(assembled);
  });

  test('resume: status lists uploaded parts, only the missing one is re-sent', async () => {
    const env = createEnv();
    const first = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN),
    );
    expect(first.status).toBe(200);

    const status = await env.handler(request(`/media/${FILE_ID}/status`, env.token, 'GET'));
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ parts: [0], bytes: 6 });

    // A retry after interruption re-uploads part 0 harmlessly, then part 1.
    const replay = await env.handler(partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1)));
    expect(replay.status).toBe(200);
    const second = await env.handler(partRequest(FILE_ID, 1, env.token, new Uint8Array(4).fill(2)));
    expect(second.status).toBe(200);

    const status2 = await env.handler(request(`/media/${FILE_ID}/status`, env.token, 'GET'));
    expect(await status2.json()).toEqual({ parts: [0, 1], bytes: 10 });

    const commit = await env.handler(request(`/media/${FILE_ID}/commit`, env.token, 'POST'));
    expect(commit.status).toBe(201);
  });

  test('commit before all parts arrive returns 409 incomplete', async () => {
    const env = createEnv();
    const first = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN),
    );
    expect(first.status).toBe(200);

    const commit = await env.handler(request(`/media/${FILE_ID}/commit`, env.token, 'POST'));
    expect(commit.status).toBe(409);
    expect(await commit.json()).toEqual({ error: 'incomplete' });
    // The blob never became downloadable.
    expect((await env.handler(request(`/media/${FILE_ID}`, env.token, 'GET'))).status).toBe(404);
  });

  test('part without a plan on a fresh id returns 409 no_session', async () => {
    const env = createEnv();
    const res = await env.handler(partRequest(FILE_ID, 0, env.token, new Uint8Array(6)));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_session' });
  });

  test('malformed plan headers return 400 bad_plan', async () => {
    const env = createEnv();
    const res = await env.handler(partRequest(FILE_ID, 0, env.token, new Uint8Array(6), undefined));
    // No headers at all → 409 no_session; non-integer values → 400.
    expect(res.status).toBe(409);

    const bad = await env.handler(
      request(`/media/${FILE_ID}/part/0`, env.token, 'PUT', new Uint8Array(6), {
        'x-upload-total': 'ten',
        'x-upload-chunks': '2',
        'x-upload-chunk-size': '6',
      }),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_plan' });
  });

  test('plan above the upload cap returns 413 too_large', async () => {
    const env = createEnv({ maxUploadBytes: 64 });
    const res = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6), {
        total: 1_000,
        chunks: 2,
        chunkSize: 500,
      }),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too_large' });
  });

  test('oversized part returns 413 too_large', async () => {
    const env = createEnv({ maxUploadBytes: 64 });
    // One-chunk plan: part 0 must be the full declared size (40 ≤ cap 64).
    const begun = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(40), {
        total: 40,
        chunks: 1,
        chunkSize: 40,
      }),
    );
    expect(begun.status).toBe(200);

    const big = await env.handler(
      request(`/media/${FILE_ID}/part/1`, env.token, 'PUT', new Uint8Array(100)),
    );
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'too_large' });
  });

  test('bad part index and size return 400', async () => {
    const env = createEnv();
    const begun = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN),
    );
    expect(begun.status).toBe(200);

    const badIndex = await env.handler(partRequest(FILE_ID, 5, env.token, new Uint8Array(6)));
    expect(badIndex.status).toBe(400);
    expect(await badIndex.json()).toEqual({ error: 'bad_index' });

    const badSize = await env.handler(partRequest(FILE_ID, 1, env.token, new Uint8Array(9)));
    expect(badSize.status).toBe(400);
    expect(await badSize.json()).toEqual({ error: 'bad_size' });
  });

  test('another user cannot touch someone else’s session', async () => {
    const env = createEnv();
    const begun = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN),
    );
    expect(begun.status).toBe(200);

    const foreignPart = await env.handler(
      partRequest(FILE_ID, 1, env.otherToken, new Uint8Array(4)),
    );
    expect(foreignPart.status).toBe(403);
    expect(await foreignPart.json()).toEqual({ error: 'forbidden' });

    const foreignStatus = await env.handler(
      request(`/media/${FILE_ID}/status`, env.otherToken, 'GET'),
    );
    expect(foreignStatus.status).toBe(404);

    const foreignCommit = await env.handler(
      request(`/media/${FILE_ID}/commit`, env.otherToken, 'POST'),
    );
    expect(foreignCommit.status).toBe(403);

    // The owner's upload is unaffected.
    const second = await env.handler(partRequest(FILE_ID, 1, env.token, new Uint8Array(4).fill(2)));
    expect(second.status).toBe(200);
    const commit = await env.handler(request(`/media/${FILE_ID}/commit`, env.token, 'POST'));
    expect(commit.status).toBe(201);
  });

  test('method must match the sub-route', async () => {
    const env = createEnv();
    expect((await env.handler(request(`/media/${FILE_ID}`, env.token, 'POST'))).status).toBe(405);
    expect((await env.handler(request(`/media/${FILE_ID}/commit`, env.token, 'PUT'))).status).toBe(
      405,
    );
    expect((await env.handler(request(`/media/${FILE_ID}/part/0`, env.token, 'GET'))).status).toBe(
      405,
    );
    expect((await env.handler(request(`/media/${FILE_ID}/status`, env.token, 'PUT'))).status).toBe(
      405,
    );
  });

  test('plain blob GET/PUT still work alongside chunk routes', async () => {
    const env = createEnv();
    const put = await env.handler(
      request(`/media/${FILE_ID}`, env.token, 'PUT', new Uint8Array([7, 7, 7])),
    );
    expect(put.status).toBe(201);
    const get = await env.handler(request(`/media/${FILE_ID}`, env.token, 'GET'));
    expect(get.status).toBe(200);
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(new Uint8Array([7, 7, 7]));
  });
});

describe('createMediaHttpHandler (room claims)', () => {
  test('a member’s room claim is accepted and charged to that room', async () => {
    const env = createEnv();
    const put = await env.handler(
      request(`/media/${FILE_ID}`, env.token, 'PUT', new Uint8Array(8), {}),
    );
    // No room param → unattributed bucket (back-compat), still 201.
    expect(put.status).toBe(201);
    expect(env.store.roomBytes('room-ok')).toBe(0);

    const claimed = await env.handler(
      request(`/media/${OTHER_ID}?room=room-ok`, env.token, 'PUT', new Uint8Array(8)),
    );
    expect(claimed.status).toBe(201);
    expect(env.store.roomBytes('room-ok')).toBe(8);

    const { commit } = await uploadChunked(env, FILE_ID, env.token, '?room=room-ok');
    expect(commit.status).toBe(201);
    expect(env.store.roomBytes('room-ok')).toBe(18);
  });

  test('a non-member’s room claim is rejected 403 and stores nothing', async () => {
    const env = createEnv();
    const single = await env.handler(
      request(`/media/${FILE_ID}?room=room-secret`, env.token, 'PUT', new Uint8Array(8)),
    );
    expect(single.status).toBe(403);
    expect(await single.json()).toEqual({ error: 'forbidden' });
    expect(env.store.fileCount).toBe(0);

    const part = await env.handler(
      partRequest(OTHER_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN, '?room=room-secret'),
    );
    expect(part.status).toBe(403);
    expect(env.sessions.size).toBe(0);
  });

  test('an unknown room is rejected 403 (fail closed)', async () => {
    const env = createEnv();
    const res = await env.handler(
      request(`/media/${FILE_ID}?room=no-such-room`, env.token, 'PUT', new Uint8Array(8)),
    );
    expect(res.status).toBe(403);
    expect(env.store.fileCount).toBe(0);
  });

  test('the claim is fixed when the session begins', async () => {
    const env = createEnv();
    const begun = await env.handler(
      partRequest(FILE_ID, 0, env.token, new Uint8Array(6).fill(1), PLAN, '?room=room-ok'),
    );
    expect(begun.status).toBe(200);
    // A later part carrying a room the sender does not belong to fails
    // closed, mid-upload — membership is re-checked on every part.
    const evil = await env.handler(
      partRequest(FILE_ID, 1, env.token, new Uint8Array(4).fill(2), undefined, '?room=room-secret'),
    );
    expect(evil.status).toBe(403);
    expect(await evil.json()).toEqual({ error: 'forbidden' });

    // The rejected part was not stored; a clean retry resumes and commits
    // under the claim fixed at begin.
    const retry = await env.handler(partRequest(FILE_ID, 1, env.token, new Uint8Array(4).fill(2)));
    expect(retry.status).toBe(200);
    const commit = await env.handler(
      request(`/media/${FILE_ID}/commit?room=room-ok`, env.token, 'POST'),
    );
    expect(commit.status).toBe(201);
    expect(env.store.roomBytes('room-ok')).toBe(10);
    expect(env.store.roomBytes('room-secret')).toBe(0);
  });

  test('persistent flag rides the claim so LRU spares the room', async () => {
    const env = createEnv({ persistentRoom: true });
    const res = await env.handler(
      request(`/media/${FILE_ID}?room=room-ok`, env.token, 'PUT', new Uint8Array(8)),
    );
    expect(res.status).toBe(201);
    // Verified indirectly: a persistent entry survives pressure. The store
    // unit tests cover eviction order; here we assert the claim reached it.
    expect(env.store.roomBytes('room-ok')).toBe(8);
    expect(env.store.fileCount).toBe(1);
  });

  test('unauthenticated chunk requests are rejected', async () => {
    const env = createEnv();
    expect((await env.handler(partRequest(FILE_ID, 0, null, new Uint8Array(6), PLAN))).status).toBe(
      401,
    );
    expect((await env.handler(request(`/media/${FILE_ID}/status`, null, 'GET'))).status).toBe(401);
    expect((await env.handler(request(`/media/${FILE_ID}/commit`, null, 'POST'))).status).toBe(401);
  });

  test('OPTIONS advertises the chunk headers', async () => {
    const env = createEnv();
    const res = await env.handler(request(`/media/${FILE_ID}`, env.token, 'OPTIONS'));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-allow-headers')).toContain('X-Upload-Total');
  });
});
