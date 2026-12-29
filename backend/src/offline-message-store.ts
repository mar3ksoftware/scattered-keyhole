import type { Database } from 'bun:sqlite';

// Transient server-side mailbox for DMs addressed to offline users
// (Discord-style offline delivery). Holds only the opaque ciphertext
// envelope the server already relays — never plaintext or keys — and each
// row is deleted the moment it is handed to the recipient, so a message is
// delivered exactly once. Retention is bounded twice over: a per-recipient
// cap and a hard TTL; the client additionally drops messages whose
// client-side expiry already passed at ingestion.

export type QueuedDm = {
  readonly id: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly to: string;
  readonly toUsername: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly timestamp: number;
};

const DEFAULT_MAX_PER_RECIPIENT = 500;
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export class OfflineMessageStore {
  readonly #db: Database;
  readonly #maxPerRecipient: number;
  readonly #ttlMs: number;

  constructor(db: Database, options?: { maxPerRecipient?: number; ttlMs?: number }) {
    this.#db = db;
    this.#maxPerRecipient = options?.maxPerRecipient ?? DEFAULT_MAX_PER_RECIPIENT;
    this.#ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS offline_messages (
        id            TEXT PRIMARY KEY,
        from_user     TEXT NOT NULL,
        from_username TEXT NOT NULL,
        to_user       TEXT NOT NULL,
        to_username   TEXT NOT NULL,
        ciphertext    TEXT NOT NULL,
        iv            TEXT NOT NULL,
        timestamp     INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_offline_messages_recipient
        ON offline_messages(to_username, timestamp);
    `);
    this.sweepExpired();
  }

  enqueue(msg: QueuedDm): void {
    this.#db.run(
      'INSERT OR REPLACE INTO offline_messages ' +
        '(id, from_user, from_username, to_user, to_username, ciphertext, iv, timestamp) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        msg.id,
        msg.from,
        msg.fromUsername,
        msg.to,
        msg.toUsername,
        msg.ciphertext,
        msg.iv,
        msg.timestamp,
      ],
    );
    this.sweepExpired();
    // Per-recipient cap: keep only the newest N rows for this recipient.
    this.#db.run(
      `DELETE FROM offline_messages
       WHERE to_username = ?
         AND id NOT IN (
           SELECT id FROM offline_messages
           WHERE to_username = ?
           ORDER BY timestamp DESC, id DESC
           LIMIT ?
         )`,
      [msg.toUsername, msg.toUsername, this.#maxPerRecipient],
    );
  }

  // Hands every queued message to the recipient and removes them: a queued
  // message is delivered exactly once, in send order.
  takeFor(username: string): QueuedDm[] {
    // Sweep first: a row older than the TTL must never be delivered, even
    // if no enqueue happened recently enough to trigger the periodic sweep.
    this.sweepExpired();
    const rows = this.#db
      .query(
        `SELECT id, from_user, from_username, to_user, to_username, ciphertext, iv, timestamp
         FROM offline_messages
         WHERE to_username = ?
         ORDER BY timestamp ASC, id ASC`,
      )
      .all(username) as {
      id: string;
      from_user: string;
      from_username: string;
      to_user: string;
      to_username: string;
      ciphertext: string;
      iv: string;
      timestamp: number;
    }[];
    if (rows.length === 0) return [];
    this.#db.run('DELETE FROM offline_messages WHERE to_username = ?', [username]);
    return rows.map((row) => ({
      id: row.id,
      from: row.from_user,
      fromUsername: row.from_username,
      to: row.to_user,
      toUsername: row.to_username,
      ciphertext: row.ciphertext,
      iv: row.iv,
      timestamp: row.timestamp,
    }));
  }

  sweepExpired(now = Date.now()): number {
    const result = this.#db.run('DELETE FROM offline_messages WHERE timestamp < ?', [
      now - this.#ttlMs,
    ]);
    return result.changes;
  }
}
