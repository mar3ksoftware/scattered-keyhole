import type { RoomClaim } from './media-store';
import { CONSTANTS } from './types';

// Incomplete chunked uploads (item 11.1): parts live in memory only — a
// restart loses them and the client restarts the upload from `status`.
// Sessions are swept after UPLOAD_SESSION_IDLE_MS of inactivity, capped
// per user and globally so a slow or hostile client cannot pin memory.
type Session = {
  readonly userId: string;
  readonly chunkCount: number;
  readonly chunkSize: number;
  readonly totalBytes: number;
  readonly claim: RoomClaim | undefined;
  readonly parts: (Uint8Array | undefined)[];
  bytesSoFar: number;
  readonly createdAt: number;
  updatedAt: number;
};

export type BeginResult = 'ok' | 'too_large' | 'too_many' | 'pending_full';
export type PartResult = 'ok' | 'not_found' | 'forbidden' | 'bad_index' | 'bad_size';
export type StatusResult = { readonly parts: number[]; readonly bytes: number } | undefined;
export type CommitResult =
  | { readonly kind: 'ok'; readonly bytes: Uint8Array; readonly claim: RoomClaim | undefined }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_found' };

type UploadSessionStoreOptions = {
  readonly idleMs?: number;
  readonly maxPerUser?: number;
  readonly maxPendingBytes?: number;
  readonly sweepIntervalMs?: number;
  readonly now?: () => number;
};

export class UploadSessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #idleMs: number;
  readonly #maxPerUser: number;
  readonly #maxPendingBytes: number;
  readonly #now: () => number;
  #pendingBytes = 0;
  #sweepTimer: ReturnType<typeof setInterval> | undefined;

  constructor(opts?: UploadSessionStoreOptions) {
    this.#idleMs = opts?.idleMs ?? CONSTANTS.UPLOAD_SESSION_IDLE_MS;
    this.#maxPerUser = opts?.maxPerUser ?? CONSTANTS.MAX_UPLOAD_SESSIONS_PER_USER;
    this.#maxPendingBytes = opts?.maxPendingBytes ?? CONSTANTS.MAX_PENDING_UPLOAD_BYTES;
    this.#now = opts?.now ?? Date.now;

    // Idle sessions must be reclaimed even when no further requests arrive.
    const sweepIntervalMs = opts?.sweepIntervalMs ?? CONSTANTS.MEDIA_SWEEP_INTERVAL_MS;
    if (sweepIntervalMs > 0) {
      this.#sweepTimer = setInterval(() => this.sweep(), sweepIntervalMs);
    }
  }

  // The caller enforces the per-upload size cap; here we bound the shape
  // of the chunk plan and the in-memory footprint it implies.
  begin(
    id: string,
    userId: string,
    totalBytes: number,
    chunkCount: number,
    chunkSize: number,
    claim: RoomClaim | undefined,
    maxFileBytes: number,
  ): BeginResult {
    if (
      !Number.isInteger(totalBytes) ||
      totalBytes <= 0 ||
      totalBytes > maxFileBytes ||
      !Number.isInteger(chunkCount) ||
      chunkCount < 1 ||
      chunkCount > CONSTANTS.MAX_UPLOAD_CHUNKS ||
      !Number.isInteger(chunkSize) ||
      chunkSize < 1 ||
      chunkSize > CONSTANTS.MAX_UPLOAD_CHUNK_BYTES ||
      chunkCount * chunkSize < totalBytes
    ) {
      return 'too_large';
    }

    const now = this.#now();
    this.sweep();

    const existing = this.#sessions.get(id);
    if (existing !== undefined) {
      if (existing.userId !== userId) return 'too_many';
      // Same owner restarting: release the old parts first.
      this.#release(id, existing);
    }

    let own = 0;
    for (const session of this.#sessions.values()) {
      if (session.userId === userId) own += 1;
    }
    if (own >= this.#maxPerUser) return 'too_many';
    if (this.#pendingBytes + totalBytes > this.#maxPendingBytes) return 'pending_full';

    this.#sessions.set(id, {
      userId,
      chunkCount,
      chunkSize,
      totalBytes,
      claim,
      parts: new Array<Uint8Array | undefined>(chunkCount),
      bytesSoFar: 0,
      createdAt: now,
      updatedAt: now,
    });
    this.#pendingBytes += totalBytes;
    return 'ok';
  }

  #release(id: string, session: Session): void {
    this.#sessions.delete(id);
    this.#pendingBytes -= session.totalBytes;
    if (this.#pendingBytes < 0) this.#pendingBytes = 0;
  }

  #owned(id: string, userId: string): Session | 'missing' | 'foreign' {
    const session = this.#sessions.get(id);
    if (session === undefined) return 'missing';
    if (session.userId !== userId) return 'foreign';
    return session;
  }

  putPart(id: string, userId: string, index: number, bytes: Uint8Array): PartResult {
    this.sweep();
    const session = this.#owned(id, userId);
    if (session === 'missing') return 'not_found';
    if (session === 'foreign') return 'forbidden';
    if (!Number.isInteger(index) || index < 0 || index >= session.chunkCount) {
      return 'bad_index';
    }
    const isLast = index === session.chunkCount - 1;
    const expected = isLast
      ? session.totalBytes - session.chunkSize * (session.chunkCount - 1)
      : session.chunkSize;
    if (bytes.length !== expected) return 'bad_size';

    const previous = session.parts[index];
    if (previous !== undefined) {
      session.bytesSoFar -= previous.length;
    }
    session.parts[index] = bytes;
    session.bytesSoFar += bytes.length;
    session.updatedAt = this.#now();
    return 'ok';
  }

  status(id: string, userId: string): StatusResult {
    this.sweep();
    const session = this.#owned(id, userId);
    if (session === 'missing' || session === 'foreign') return undefined;
    const parts: number[] = [];
    for (let i = 0; i < session.parts.length; i += 1) {
      if (session.parts[i] !== undefined) parts.push(i);
    }
    return { parts, bytes: session.bytesSoFar };
  }

  commit(id: string, userId: string): CommitResult {
    this.sweep();
    const session = this.#owned(id, userId);
    if (session === 'missing') return { kind: 'not_found' };
    if (session === 'foreign') return { kind: 'forbidden' };
    // Index loop, not .some(): new Array(n) leaves holes that .some skips.
    for (let i = 0; i < session.parts.length; i += 1) {
      if (session.parts[i] === undefined) return { kind: 'incomplete' };
    }
    const assembled = new Uint8Array(session.totalBytes);
    let offset = 0;
    for (const part of session.parts) {
      // Defensive: the loop above proved every slot is filled and putPart
      // validated sizes, so the copy cannot overflow.
      assembled.set(part as Uint8Array, offset);
      offset += (part as Uint8Array).length;
    }
    this.#release(id, session);
    return { kind: 'ok', bytes: assembled, claim: session.claim };
  }

  // Idle sessions only: an upload that keeps sending parts stays alive
  // (updatedAt slides), a stalled one is dropped after idleMs.
  sweep(): number {
    const now = this.#now();
    let removed = 0;
    for (const [id, session] of [...this.#sessions]) {
      if (now - session.updatedAt >= this.#idleMs) {
        this.#release(id, session);
        removed += 1;
      }
    }
    return removed;
  }

  get pendingBytes(): number {
    return this.#pendingBytes;
  }

  get size(): number {
    return this.#sessions.size;
  }

  destroy(): void {
    if (this.#sweepTimer !== undefined) {
      clearInterval(this.#sweepTimer);
      this.#sweepTimer = undefined;
    }
    this.#sessions.clear();
    this.#pendingBytes = 0;
  }
}
