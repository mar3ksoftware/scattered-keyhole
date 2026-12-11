import { describe, expect, test } from 'bun:test';
import { UploadSessionStore } from './upload-session-store';

function bytes(size: number): Uint8Array {
  return new Uint8Array(size).fill(9);
}

describe('UploadSessionStore', () => {
  test('begin validates the upload plan shape', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0 });
    try {
      // (id, userId, totalBytes, chunkCount, chunkSize, claim, maxFileBytes)
      expect(store.begin('a', 'u1', 10, 2, 6, undefined, 100)).toBe('ok');
      expect(store.begin('b', 'u1', 101, 2, 51, undefined, 100)).toBe('too_large');
      expect(store.begin('c', 'u1', 0, 2, 6, undefined, 100)).toBe('too_large');
      expect(store.begin('d', 'u1', 10, 0, 6, undefined, 100)).toBe('too_large');
      expect(store.begin('e', 'u1', 10, 1_000, 6, undefined, 100)).toBe('too_large');
      expect(store.begin('f', 'u1', 10, 2, 0, undefined, 100)).toBe('too_large');
      // chunks * chunkSize must cover the declared total.
      expect(store.begin('g', 'u1', 100, 2, 6, undefined, 100)).toBe('too_large');
      expect(store.size).toBe(1);
      expect(store.pendingBytes).toBe(10);
    } finally {
      store.destroy();
    }
  });

  test('per-user session cap and global pending-byte cap', () => {
    const store = new UploadSessionStore({
      sweepIntervalMs: 0,
      maxPerUser: 1,
      maxPendingBytes: 50,
    });
    try {
      expect(store.begin('a', 'u1', 40, 1, 40, undefined, 100)).toBe('ok');
      expect(store.begin('b', 'u1', 10, 1, 10, undefined, 100)).toBe('too_many');
      // Another user still fits their own session but hits the pending cap.
      expect(store.begin('c', 'u2', 20, 1, 20, undefined, 100)).toBe('pending_full');
      expect(store.size).toBe(1);
      expect(store.pendingBytes).toBe(40);
    } finally {
      store.destroy();
    }
  });

  test('same owner restarting an id releases the old session', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0, maxPerUser: 1 });
    try {
      expect(store.begin('a', 'u1', 40, 1, 40, undefined, 100)).toBe('ok');
      expect(store.begin('a', 'u1', 20, 1, 20, undefined, 100)).toBe('ok');
      expect(store.size).toBe(1);
      expect(store.pendingBytes).toBe(20);
      expect(store.status('a', 'u1')).toEqual({ parts: [], bytes: 0 });
    } finally {
      store.destroy();
    }
  });

  test('parts validate ownership, index and exact size', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0 });
    try {
      expect(store.begin('a', 'u1', 10, 2, 6, undefined, 100)).toBe('ok');

      expect(store.putPart('a', 'u2', 0, bytes(6))).toBe('forbidden');
      expect(store.putPart('missing', 'u1', 0, bytes(6))).toBe('not_found');
      expect(store.putPart('a', 'u1', 2, bytes(6))).toBe('bad_index');
      expect(store.putPart('a', 'u1', -1, bytes(6))).toBe('bad_index');
      // First chunk must be exactly chunkSize, last exactly the remainder.
      expect(store.putPart('a', 'u1', 0, bytes(5))).toBe('bad_size');
      expect(store.putPart('a', 'u1', 1, bytes(6))).toBe('bad_size');

      expect(store.putPart('a', 'u1', 0, bytes(6))).toBe('ok');
      expect(store.putPart('a', 'u1', 1, bytes(4))).toBe('ok');
      expect(store.status('a', 'u1')).toEqual({ parts: [0, 1], bytes: 10 });
      // Re-uploading a part replaces it without double-counting bytes.
      expect(store.putPart('a', 'u1', 0, bytes(6))).toBe('ok');
      expect(store.status('a', 'u1')).toEqual({ parts: [0, 1], bytes: 10 });
    } finally {
      store.destroy();
    }
  });

  test('commit assembles parts in order and releases the session', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0 });
    try {
      expect(store.begin('a', 'u1', 10, 2, 6, { room: 'r1' }, 100)).toBe('ok');
      expect(store.putPart('a', 'u1', 0, bytes(6))).toBe('ok');
      expect(store.putPart('a', 'u1', 1, bytes(4))).toBe('ok');

      const result = store.commit('a', 'u1');
      expect(result.kind).toBe('ok');
      if (result.kind === 'ok') {
        expect(result.bytes.length).toBe(10);
        expect(result.bytes[0]).toBe(9);
        expect(result.bytes[9]).toBe(9);
        expect(result.claim).toEqual({ room: 'r1' });
      }
      expect(store.size).toBe(0);
      expect(store.pendingBytes).toBe(0);
      expect(store.commit('a', 'u1')).toEqual({ kind: 'not_found' });
    } finally {
      store.destroy();
    }
  });

  test('commit refuses incomplete sessions and foreign users', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0 });
    try {
      expect(store.begin('a', 'u1', 10, 2, 6, undefined, 100)).toBe('ok');
      expect(store.putPart('a', 'u1', 0, bytes(6))).toBe('ok');

      expect(store.commit('a', 'u2')).toEqual({ kind: 'forbidden' });
      expect(store.commit('a', 'u1')).toEqual({ kind: 'incomplete' });
      // The failed commit must not consume the session: resume still works.
      expect(store.status('a', 'u1')).toEqual({ parts: [0], bytes: 6 });
      expect(store.putPart('a', 'u1', 1, bytes(4))).toBe('ok');
      expect(store.commit('a', 'u1').kind).toBe('ok');
    } finally {
      store.destroy();
    }
  });

  test('sweep drops idle sessions and fixes pending totals', () => {
    let now = 0;
    const store = new UploadSessionStore({ sweepIntervalMs: 0, idleMs: 1_000, now: () => now });
    try {
      expect(store.begin('a', 'u1', 40, 1, 40, undefined, 100)).toBe('ok');
      expect(store.begin('b', 'u2', 30, 1, 30, undefined, 100)).toBe('ok');
      expect(store.pendingBytes).toBe(70);

      now = 500;
      expect(store.putPart('a', 'u1', 0, bytes(40))).toBe('ok'); // slides a's clock
      now = 1_100;
      expect(store.sweep()).toBe(1); // b (idle since 0) dropped, a (active at 500) lives
      expect(store.size).toBe(1);
      expect(store.pendingBytes).toBe(40);
      expect(store.status('b', 'u2')).toBeUndefined();

      now = 1_600;
      expect(store.sweep()).toBe(1);
      expect(store.pendingBytes).toBe(0);
      expect(store.size).toBe(0);
    } finally {
      store.destroy();
    }
  });

  test('destroy clears everything', () => {
    const store = new UploadSessionStore({ sweepIntervalMs: 0 });
    expect(store.begin('a', 'u1', 40, 1, 40, undefined, 100)).toBe('ok');
    store.destroy();
    expect(store.size).toBe(0);
    expect(store.pendingBytes).toBe(0);
    expect(store.status('a', 'u1')).toBeUndefined();
  });
});
