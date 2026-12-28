import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { OfflineMessageStore, type QueuedDm } from './offline-message-store';

// Timestamps are anchored to now so enqueue's TTL sweep (30d default) never
// eats fixtures mid-test.
const NOW = Date.now();

function dm(overrides: Partial<QueuedDm> = {}): QueuedDm {
  return {
    id: 'm1',
    from: 'u-alice',
    fromUsername: 'alice',
    to: 'u-bob',
    toUsername: 'bob',
    ciphertext: 'ct',
    iv: 'iv',
    timestamp: NOW,
    ...overrides,
  };
}

describe('OfflineMessageStore', () => {
  test('enqueue then takeFor round-trips the envelope and empties the mailbox', () => {
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db);
    store.enqueue(dm());
    const rows = store.takeFor('bob');
    expect(rows.length).toBe(1);
    expect(rows[0]).toEqual(dm());
    // Delivered exactly once.
    expect(store.takeFor('bob').length).toBe(0);
    store.takeFor('alice'); // no stray rows for other recipients
    db.close();
  });

  test('takeFor returns only the recipient rows, in send order', () => {
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db);
    store.enqueue(dm({ id: 'm2', timestamp: NOW + 2000, ciphertext: 'second' }));
    store.enqueue(dm({ id: 'm1', timestamp: NOW + 1000, ciphertext: 'first' }));
    store.enqueue(dm({ id: 'm3', toUsername: 'carol', to: 'u-carol', timestamp: NOW + 1500 }));

    const rows = store.takeFor('bob');
    expect(rows.map((row) => row.id)).toEqual(['m1', 'm2']);
    expect(rows[0]?.ciphertext).toBe('first');
    expect(store.takeFor('carol').length).toBe(1);
    db.close();
  });

  test('per-recipient cap evicts the oldest rows', () => {
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db, { maxPerRecipient: 2 });
    for (let i = 0; i < 3; i++) {
      store.enqueue(dm({ id: `m${i}`, timestamp: NOW + i }));
    }
    const rows = store.takeFor('bob');
    expect(rows.map((row) => row.id)).toEqual(['m1', 'm2']);
    db.close();
  });

  test('cap applies per recipient, not globally', () => {
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db, { maxPerRecipient: 1 });
    store.enqueue(dm({ id: 'a1', toUsername: 'alice', to: 'u-alice' }));
    store.enqueue(dm({ id: 'b1' }));
    store.enqueue(dm({ id: 'b2', timestamp: NOW + 2000 }));
    expect(store.takeFor('alice').map((row) => row.id)).toEqual(['a1']);
    expect(store.takeFor('bob').map((row) => row.id)).toEqual(['b2']);
    db.close();
  });

  test('sweepExpired drops rows past the TTL', () => {
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db, { ttlMs: 1000 });
    store.enqueue(dm({ id: 'old', timestamp: NOW }));
    store.enqueue(dm({ id: 'new', timestamp: NOW + 4000 }));
    const removed = store.sweepExpired(NOW + 4500);
    expect(removed).toBe(1);
    expect(store.takeFor('bob').map((row) => row.id)).toEqual(['new']);
    db.close();
  });

  test('constructor sweeps leftovers from a previous run', () => {
    const db = new Database(':memory:');
    db.exec(
      `CREATE TABLE IF NOT EXISTS offline_messages (
        id TEXT PRIMARY KEY, from_user TEXT NOT NULL, from_username TEXT NOT NULL,
        to_user TEXT NOT NULL, to_username TEXT NOT NULL, ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL, timestamp INTEGER NOT NULL)`,
    );
    db.run('INSERT INTO offline_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      'stale',
      'u-alice',
      'alice',
      'u-bob',
      'bob',
      'ct',
      'iv',
      NOW - 5000,
    ]);
    const store = new OfflineMessageStore(db, { ttlMs: 1000 });
    expect(store.takeFor('bob').length).toBe(0);
    db.close();
  });

  test('takeFor never delivers a row past the TTL even without a recent sweep', () => {
    // Regression: takeFor used to SELECT first, so a row that aged out
    // between two enqueues (no sweep ran in between) was still delivered.
    const db = new Database(':memory:');
    const store = new OfflineMessageStore(db, { ttlMs: 1000 });
    store.enqueue(dm({ id: 'fresh', timestamp: NOW }));
    // Insert an already-expired row straight into the table: no enqueue
    // (and therefore no sweep) happens after it appears.
    db.run('INSERT INTO offline_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      'expired',
      'u-alice',
      'alice',
      'u-bob',
      'bob',
      'ct-old',
      'iv',
      NOW - 5000,
    ]);
    const rows = store.takeFor('bob');
    expect(rows.map((row) => row.id)).toEqual(['fresh']);
    expect(rows[0]?.ciphertext).toBe('ct');
    // The expired row is gone for good, not waiting for a later sweep.
    expect(db.query('SELECT COUNT(*) AS n FROM offline_messages').get()).toEqual({ n: 0 });
    db.close();
  });
});
