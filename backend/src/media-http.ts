import type { Logger } from 'pino';
import type { MediaAuth } from './media-auth';
import type { MediaStore, RoomClaim } from './media-store';
import type { RateLimiterRegistry } from './rate-limiter';
import { CONSTANTS } from './types';
import type { UploadSessionStore } from './upload-session-store';

const DEFAULT_PREFIX = '/media/';
const DEFAULT_MAX_UPLOAD_BYTES = CONSTANTS.MAX_MEDIA_BYTES + 16;
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BEARER = /^Bearer\s+(\S+)$/;
const ALLOW_METHODS = 'GET, PUT, OPTIONS';
const ALLOW_METHODS_CHUNKED = 'GET, PUT, POST, OPTIONS';

// Room membership + persistence are owned by the socket layer; the media
// handler only asks this resolver whether a claim is allowed (item 11.4).
// Fail-closed: a claim that cannot be verified is rejected, never charged
// to the wrong bucket.
export type RoomResolution =
  | { readonly ok: true; readonly persistent: boolean }
  | { readonly ok: false };
export type ResolveRoom = (room: string, userId: string) => RoomResolution;

// The same handler serves media and avatars: only the route prefix, the
// upload cap and the log label differ (avatars use their own store with a
// 30-day TTL). The server never inspects the bytes either way. Media gets
// the optional chunked-upload routes (item 11.1) and room claims (11.4).
export type MediaHttpOptions = {
  readonly prefix?: string | undefined;
  readonly maxUploadBytes?: number | undefined;
  readonly label?: string | undefined;
  readonly chunked?: boolean | undefined;
  readonly sessions?: UploadSessionStore | undefined;
  readonly resolveRoom?: ResolveRoom | undefined;
};

type ResolvedId =
  | { readonly kind: 'ok'; readonly id: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' };

function resolveId(pathname: string, prefix: string): ResolvedId {
  if (!pathname.startsWith(prefix)) {
    return { kind: 'missing' };
  }
  const rest = pathname.slice(prefix.length);
  if (rest === '' || rest.includes('/')) {
    return { kind: 'missing' };
  }
  return MEDIA_ID.test(rest) ? { kind: 'ok', id: rest } : { kind: 'invalid' };
}

// Chunked sub-route: `<uuid>` (plain blob) | `<uuid>/status` |
// `<uuid>/commit` | `<uuid>/part/<n>`.
type ChunkRoute =
  | { readonly kind: 'ok'; readonly id: string; readonly route: 'blob' | 'status' | 'commit' }
  | { readonly kind: 'part'; readonly id: string; readonly index: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' };

function resolveChunk(pathname: string, prefix: string): ChunkRoute {
  if (!pathname.startsWith(prefix)) return { kind: 'missing' };
  const segments = pathname.slice(prefix.length).split('/');
  if (segments.length < 1 || segments.length > 3 || !MEDIA_ID.test(segments[0] ?? '')) {
    return { kind: 'invalid' };
  }
  const id = segments[0] as string;
  if (segments.length === 1) return { kind: 'ok', id, route: 'blob' };
  const kind = segments[1];
  if (segments.length === 2) {
    if (kind === 'status') return { kind: 'ok', id, route: 'status' };
    if (kind === 'commit') return { kind: 'ok', id, route: 'commit' };
    return { kind: 'invalid' };
  }
  const tail = segments[2];
  if (kind === 'part' && tail !== undefined && /^\d+$/.test(tail)) {
    const index = Number(tail);
    if (Number.isInteger(index) && index >= 0) return { kind: 'part', id, index };
  }
  return { kind: 'invalid' };
}

function corsHeaders(req: Request, corsOrigins: readonly string[]): Headers {
  const headers = new Headers();
  const origin = req.headers.get('origin');
  if (corsOrigins.includes('*')) {
    headers.set('access-control-allow-origin', '*');
  } else if (origin !== null && corsOrigins.includes(origin)) {
    headers.set('access-control-allow-origin', origin);
    headers.set('vary', 'Origin');
  }
  return headers;
}

function jsonResponse(status: number, body: unknown, cors: Headers): Response {
  const headers = new Headers(cors);
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(status: number, code: string, cors: Headers): Response {
  return jsonResponse(status, { error: code }, cors);
}

export function createMediaHttpHandler(
  mediaStore: MediaStore,
  mediaAuth: MediaAuth,
  rateLimiters: RateLimiterRegistry,
  corsOrigins: readonly string[],
  logger: Logger,
  options?: MediaHttpOptions,
): (req: Request) => Promise<Response> {
  const prefix = options?.prefix ?? DEFAULT_PREFIX;
  const maxUploadBytes = options?.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const label = options?.label ?? 'media';
  const chunked = options?.chunked === true;
  const sessions = options?.sessions;
  const resolveRoom = options?.resolveRoom;
  const allowMethods = chunked ? ALLOW_METHODS_CHUNKED : ALLOW_METHODS;

  // `?room=` claim: absent → unattributed bucket (back-compat); present →
  // must be verified against membership or the upload is rejected.
  function claimFor(url: URL, userId: string): RoomClaim | 'forbidden' {
    const room = url.searchParams.get('room');
    if (room === null || room === '') return {};
    if (resolveRoom === undefined) return 'forbidden';
    const resolution = resolveRoom(room, userId);
    if (!resolution.ok) return 'forbidden';
    return { room, persistent: resolution.persistent };
  }

  return async (req: Request): Promise<Response> => {
    const cors = corsHeaders(req, corsOrigins);
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      cors.set('access-control-allow-methods', allowMethods);
      cors.set(
        'access-control-allow-headers',
        chunked
          ? 'Authorization, Content-Type, X-Upload-Total, X-Upload-Chunks, X-Upload-Chunk-Size'
          : 'Authorization, Content-Type',
      );
      cors.set('access-control-max-age', '86400');
      return new Response(null, { status: 204, headers: cors });
    }

    const isCommit = chunked && req.method === 'POST';
    if (req.method !== 'GET' && req.method !== 'PUT' && !isCommit) {
      cors.set('allow', allowMethods);
      return errorResponse(405, 'method_not_allowed', cors);
    }

    // Resolve the sub-route first: chunk paths contain slashes that the
    // plain id resolver rejects.
    let fileId: string;
    let route: 'blob' | 'part' | 'status' | 'commit' = 'blob';
    let partIndex = -1;
    if (chunked) {
      const chunk = resolveChunk(url.pathname, prefix);
      if (chunk.kind === 'missing') return errorResponse(404, 'not_found', cors);
      if (chunk.kind === 'invalid') return errorResponse(400, 'invalid_id', cors);
      fileId = chunk.id;
      if (chunk.kind === 'part') {
        route = 'part';
        partIndex = chunk.index;
      } else {
        route = chunk.route;
      }
      // Method must match the sub-route: POST is commit-only, parts are
      // PUT-only, status is GET-only (a PUT to status would otherwise fall
      // through and store an empty blob).
      const methodOk =
        (route === 'blob' && (req.method === 'GET' || req.method === 'PUT')) ||
        (route === 'status' && req.method === 'GET') ||
        (route === 'commit' && req.method === 'POST') ||
        (route === 'part' && req.method === 'PUT');
      if (!methodOk) {
        cors.set('allow', allowMethods);
        return errorResponse(405, 'method_not_allowed', cors);
      }
    } else {
      const resolved = resolveId(url.pathname, prefix);
      if (resolved.kind === 'missing') return errorResponse(404, 'not_found', cors);
      if (resolved.kind === 'invalid') return errorResponse(400, 'invalid_id', cors);
      fileId = resolved.id;
    }

    const authHeader = req.headers.get('authorization');
    const bearer = authHeader === null ? undefined : BEARER.exec(authHeader)?.[1];
    const identity = bearer === undefined ? undefined : mediaAuth.verify(bearer);
    if (identity === undefined || bearer === undefined) {
      return errorResponse(401, 'unauthorized', cors);
    }
    const userId = identity.userId;

    // Reads: blob download (existing) and chunk status (resume support).
    if (req.method === 'GET' && route === 'status') {
      const rate = rateLimiters.check(bearer);
      if (!rate.allowed) return errorResponse(429, 'rate_limited', cors);
      if (sessions === undefined) return errorResponse(404, 'not_found', cors);
      const status = sessions.status(fileId, userId);
      if (status === undefined) return errorResponse(404, 'not_found', cors);
      return jsonResponse(200, status, cors);
    }
    if (req.method === 'GET') {
      const bytes = mediaStore.get(fileId);
      if (bytes === undefined) {
        return errorResponse(404, 'not_found', cors);
      }
      const headers = new Headers(cors);
      headers.set('content-type', 'application/octet-stream');
      headers.set('cache-control', 'no-store');
      logger.info({ fileId }, `${label} downloaded`);
      return new Response(bytes, { status: 200, headers });
    }

    // Every mutating route is rate-limited (roadmap: 10/s per handler).
    const rate = rateLimiters.check(bearer);
    if (!rate.allowed) {
      return errorResponse(429, 'rate_limited', cors);
    }

    const contentLength = req.headers.get('content-length');
    if (contentLength !== null) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > maxUploadBytes) {
        return errorResponse(413, 'too_large', cors);
      }
    }
    const body = new Uint8Array(await req.arrayBuffer());
    if (body.length > maxUploadBytes) {
      return errorResponse(413, 'too_large', cors);
    }

    if (route === 'commit') {
      if (sessions === undefined) return errorResponse(404, 'not_found', cors);
      const result = sessions.commit(fileId, userId);
      if (result.kind === 'not_found') return errorResponse(404, 'not_found', cors);
      if (result.kind === 'forbidden') return errorResponse(403, 'forbidden', cors);
      if (result.kind === 'incomplete') return errorResponse(409, 'incomplete', cors);
      // The room claim was verified when the session began.
      const stored = mediaStore.put(fileId, result.bytes, result.claim);
      if (stored === 'too_large') return errorResponse(413, 'too_large', cors);
      if (stored === 'quota_exceeded') return errorResponse(507, 'storage_full', cors);
      logger.info({ fileId, bytes: result.bytes.length }, `${label} uploaded (chunked)`);
      return jsonResponse(201, { ok: true }, cors);
    }

    if (route === 'part') {
      if (sessions === undefined) return errorResponse(404, 'not_found', cors);
      // Membership is re-checked on every part: a room param that does not
      // resolve to membership fails closed even mid-upload.
      const claim = claimFor(url, userId);
      if (claim === 'forbidden') return errorResponse(403, 'forbidden', cors);
      // Part size bound: the plan (total/count/size) is validated at begin;
      // here we only sanity-check the wire unit.
      if (body.length > CONSTANTS.MAX_UPLOAD_CHUNK_BYTES) {
        return errorResponse(413, 'too_large', cors);
      }
      let result = sessions.putPart(fileId, userId, partIndex, body);
      if (result === 'not_found') {
        // First part carries the upload plan; it opens the session.
        const rawTotal = req.headers.get('x-upload-total');
        const rawChunks = req.headers.get('x-upload-chunks');
        const rawChunkSize = req.headers.get('x-upload-chunk-size');
        if (rawTotal === null || rawChunks === null || rawChunkSize === null) {
          return errorResponse(409, 'no_session', cors);
        }
        const total = Number(rawTotal);
        const chunks = Number(rawChunks);
        const chunkSize = Number(rawChunkSize);
        if (!Number.isInteger(total) || !Number.isInteger(chunks) || !Number.isInteger(chunkSize)) {
          return errorResponse(400, 'bad_plan', cors);
        }
        const begun = sessions.begin(
          fileId,
          userId,
          total,
          chunks,
          chunkSize,
          claim,
          maxUploadBytes,
        );
        if (begun === 'too_large') return errorResponse(413, 'too_large', cors);
        if (begun === 'too_many') return errorResponse(429, 'too_many_sessions', cors);
        if (begun === 'pending_full') return errorResponse(507, 'storage_full', cors);
        result = sessions.putPart(fileId, userId, partIndex, body);
      }
      if (result === 'not_found') return errorResponse(404, 'not_found', cors);
      if (result === 'forbidden') return errorResponse(403, 'forbidden', cors);
      if (result === 'bad_index') return errorResponse(400, 'bad_index', cors);
      if (result === 'bad_size') return errorResponse(400, 'bad_size', cors);
      return jsonResponse(200, { ok: true, index: partIndex }, cors);
    }

    // Single-shot PUT (existing path, now room-aware).
    const claim = claimFor(url, userId);
    if (claim === 'forbidden') return errorResponse(403, 'forbidden', cors);
    const stored = mediaStore.put(fileId, body, claim);
    if (stored === 'too_large') {
      return errorResponse(413, 'too_large', cors);
    }
    if (stored === 'quota_exceeded') {
      return errorResponse(507, 'storage_full', cors);
    }

    logger.info({ fileId, bytes: body.length }, `${label} uploaded`);
    return jsonResponse(201, { ok: true }, cors);
  };
}
