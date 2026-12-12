import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONSTANTS } from './types';

type MediaEntry = {
  readonly bytes: Uint8Array;
  readonly createdAt: number;
  readonly room?: string;
  readonly persistent?: boolean;
};

// Blob-level claim attached at upload time (item 11.4): which room the
// ciphertext is charged to, and whether that room is persistent (protected
// from LRU eviction). The server learns only the room id it already routes
// for; bytes stay opaque.
export type RoomClaim = { readonly room?: string; readonly persistent?: boolean };

type MediaStoreOptions = {
  readonly ttlMs?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxFiles?: number;
  readonly maxRoomBytes?: number;
  readonly sweepIntervalMs?: number;
  readonly now?: () => number;
  readonly diskDir?: string;
  readonly wipeOnStartup?: boolean;
  // When false (avatar store) a full store rejects instead of evicting the
  // oldest blob: avatars are re-announced, media is not.
  readonly evictOnPressure?: boolean;
};

export class MediaStore {
  readonly #entries = new Map<string, MediaEntry>();
  readonly #roomBytes = new Map<string, number>();
  readonly #ttlMs: number;
  readonly #maxFileBytes: number;
  readonly #maxTotalBytes: number;
  readonly #maxFiles: number;
  readonly #maxRoomBytes: number;
  readonly #evictOnPressure: boolean;
  readonly #now: () => number;
  readonly #diskDir: string | undefined;
  #totalBytes = 0;
  #fileCount = 0;
  #sweepTimer: ReturnType<typeof setInterval> | undefined;

  constructor(opts?: MediaStoreOptions) {
    this.#ttlMs = opts?.ttlMs ?? CONSTANTS.MEDIA_TTL_MS;
    this.#maxFileBytes = opts?.maxFileBytes ?? CONSTANTS.MAX_MEDIA_BYTES + 16;
    this.#maxTotalBytes = opts?.maxTotalBytes ?? CONSTANTS.MAX_MEDIA_TOTAL_BYTES;
    this.#maxFiles = opts?.maxFiles ?? CONSTANTS.MAX_MEDIA_FILES;
    this.#maxRoomBytes = opts?.maxRoomBytes ?? CONSTANTS.MAX_ROOM_MEDIA_BYTES;
    this.#evictOnPressure = opts?.evictOnPressure ?? true;
    this.#now = opts?.now ?? Date.now;
    this.#diskDir = opts?.diskDir;

    if (this.#diskDir !== undefined) {
      mkdirSync(this.#diskDir, { recursive: true });
      if (opts?.wipeOnStartup === true) {
        try {
          for (const name of readdirSync(this.#diskDir)) {
            try {
              unlinkSync(join(this.#diskDir, name));
            } catch {
              /* ignore */
            }
          }
        } catch {
          /* ignore */
        }
      }
    }

    const sweepIntervalMs = opts?.sweepIntervalMs ?? CONSTANTS.MEDIA_SWEEP_INTERVAL_MS;
    if (sweepIntervalMs > 0) {
      this.#sweepTimer = setInterval(() => this.sweep(), sweepIntervalMs);
    }
  }

  #path(id: string): string | undefined {
    if (this.#diskDir === undefined) return undefined;
    const safe = id.replace(/[^a-zA-Z0-9._-]/g, '_');
    return join(this.#diskDir, safe);
  }

  #unlinkDisk(id: string): void {
    const p = this.#path(id);
    if (p === undefined) return;
    try {
      unlinkSync(p);
    } catch {
      /* ignore */
    }
  }

  // Drop one entry and fix every running total (global + room).
  #drop(id: string, entry: MediaEntry): void {
    this.#entries.delete(id);
    this.#totalBytes -= entry.bytes.length;
    this.#fileCount -= 1;
    if (entry.room !== undefined) {
      const next = (this.#roomBytes.get(entry.room) ?? 0) - entry.bytes.length;
      if (next <= 0) this.#roomBytes.delete(entry.room);
      else this.#roomBytes.set(entry.room, next);
    }
    this.#unlinkDisk(id);
  }

  // An expired entry counts as absent; drop it and fix the running totals.
  #takeLive(id: string, now: number): MediaEntry | undefined {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      // No metadata in memory for this id (e.g. after restart) — treat as
      // absent; disk-backed bytes without metadata are unreachable anyway.
      return undefined;
    }
    if (now - entry.createdAt >= this.#ttlMs) {
      this.#drop(id, entry);
      return undefined;
    }
    return entry;
  }

  // Oldest evictable entry (LRU by createdAt) inside the optional room
  // scope. Persistent-room blobs are never candidates, and neither is the
  // entry currently being re-put (excludeId).
  #lruEvictable(room?: string, excludeId?: string): [string, MediaEntry] | undefined {
    let oldest: [string, MediaEntry] | undefined;
    for (const pair of this.#entries) {
      if (pair[0] === excludeId) continue;
      const entry = pair[1];
      if (entry.persistent === true) continue;
      if (room !== undefined && entry.room !== room) continue;
      if (oldest === undefined || entry.createdAt < oldest[1].createdAt) {
        oldest = pair;
      }
    }
    return oldest;
  }

  // Bytes + entries that pressure eviction could reclaim for this put:
  // everything evictable except the entry being (re)placed.
  #evictableStats(id: string, room?: string): { bytes: number; count: number } {
    let bytes = 0;
    let count = 0;
    for (const pair of this.#entries) {
      if (pair[0] === id) continue;
      const entry = pair[1];
      if (entry.persistent === true) continue;
      if (room !== undefined && entry.room !== room) continue;
      bytes += entry.bytes.length;
      count += 1;
    }
    return { bytes, count };
  }

  put(id: string, bytes: Uint8Array, claim?: RoomClaim): 'ok' | 'too_large' | 'quota_exceeded' {
    if (bytes.length > this.#maxFileBytes) {
      return 'too_large';
    }

    const now = this.#now();
    const existing = this.#takeLive(id, now);
    const replacedBytes = existing?.bytes.length ?? 0;
    const replacedRoom = existing?.room;
    const room = claim?.room;

    const roomOver = (): boolean => {
      if (room === undefined) return false;
      const current =
        (this.#roomBytes.get(room) ?? 0) - (replacedRoom === room ? replacedBytes : 0);
      return current + bytes.length > this.#maxRoomBytes;
    };
    const globalOver = (): boolean =>
      this.#totalBytes - replacedBytes + bytes.length > this.#maxTotalBytes ||
      this.#fileCount - (existing === undefined ? 0 : 1) + 1 > this.#maxFiles;

    // Quota pressure → LRU-evict the oldest unprotected blob: first within
    // the target room (so a full room cannot cannibalize others), then
    // globally. Never touches persistent-room entries.
    //
    // Pre-check before dropping anything: evict-then-fail would lose data
    // without making room, so we only start evicting when reclaiming EVERY
    // evictable entry is guaranteed to make the put fit.
    if (this.#evictOnPressure) {
      if (roomOver() && room !== undefined) {
        const stats = this.#evictableStats(id, room);
        const currentRoom =
          (this.#roomBytes.get(room) ?? 0) - (replacedRoom === room ? replacedBytes : 0);
        if (currentRoom + bytes.length - stats.bytes > this.#maxRoomBytes) {
          return 'quota_exceeded';
        }
        while (roomOver()) {
          const victim = this.#lruEvictable(room, id);
          if (victim === undefined) return 'quota_exceeded';
          this.#drop(victim[0], victim[1]);
        }
      }
      if (globalOver()) {
        const stats = this.#evictableStats(id);
        const currentGlobal = this.#totalBytes - replacedBytes;
        const currentCount = this.#fileCount - (existing === undefined ? 0 : 1);
        if (
          currentGlobal + bytes.length - stats.bytes > this.#maxTotalBytes ||
          currentCount + 1 - stats.count > this.#maxFiles
        ) {
          return 'quota_exceeded';
        }
        while (globalOver()) {
          const victim = this.#lruEvictable(undefined, id);
          if (victim === undefined) return 'quota_exceeded';
          this.#drop(victim[0], victim[1]);
        }
      }
    } else if (roomOver() || globalOver()) {
      return 'quota_exceeded';
    }

    const p = this.#path(id);
    if (p !== undefined) {
      try {
        writeFileSync(p, bytes);
      } catch {
        return 'quota_exceeded';
      }
    }

    this.#entries.set(id, {
      bytes,
      createdAt: now,
      ...(room === undefined ? {} : { room }),
      ...(claim?.persistent === true ? { persistent: true } : {}),
    });
    this.#totalBytes = this.#totalBytes - replacedBytes + bytes.length;
    this.#fileCount = this.#fileCount - (existing === undefined ? 0 : 1) + 1;
    if (room !== undefined && replacedRoom !== room) {
      // New claim (or a re-put under a different room): move the bytes.
      if (replacedRoom !== undefined && existing !== undefined) {
        const backfill = (this.#roomBytes.get(replacedRoom) ?? 0) - replacedBytes;
        if (backfill <= 0) this.#roomBytes.delete(replacedRoom);
        else this.#roomBytes.set(replacedRoom, backfill);
      }
      this.#roomBytes.set(room, (this.#roomBytes.get(room) ?? 0) + bytes.length);
    } else if (room !== undefined && existing !== undefined) {
      // Same room re-put: net the difference only.
      const delta = bytes.length - replacedBytes;
      if (delta !== 0) this.#roomBytes.set(room, (this.#roomBytes.get(room) ?? 0) + delta);
    } else if (room !== undefined) {
      this.#roomBytes.set(room, (this.#roomBytes.get(room) ?? 0) + bytes.length);
    } else if (replacedRoom !== undefined && existing !== undefined) {
      // Claim dropped on re-put: release the old room's accounting.
      const backfill = (this.#roomBytes.get(replacedRoom) ?? 0) - replacedBytes;
      if (backfill <= 0) this.#roomBytes.delete(replacedRoom);
      else this.#roomBytes.set(replacedRoom, backfill);
    }
    return 'ok';
  }

  get(id: string): Uint8Array | undefined {
    const entry = this.#takeLive(id, this.#now());
    if (entry === undefined) {
      const p = this.#path(id);
      if (p === undefined) return undefined;
      try {
        return new Uint8Array(readFileSync(p));
      } catch {
        return undefined;
      }
    }
    return entry.bytes;
  }

  sweep(): number {
    const now = this.#now();
    let removed = 0;
    for (const [id, entry] of [...this.#entries]) {
      if (now - entry.createdAt >= this.#ttlMs) {
        this.#drop(id, entry);
        removed += 1;
      }
    }
    return removed;
  }

  get totalBytes(): number {
    return this.#totalBytes;
  }

  get fileCount(): number {
    return this.#fileCount;
  }

  roomBytes(room: string): number {
    return this.#roomBytes.get(room) ?? 0;
  }

  destroy(): void {
    if (this.#sweepTimer !== undefined) {
      clearInterval(this.#sweepTimer);
      this.#sweepTimer = undefined;
    }
  }
}
