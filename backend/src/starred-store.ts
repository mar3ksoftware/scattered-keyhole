import type { Database } from 'bun:sqlite';

// Per-user starred message ids. A starred entry keeps the message id + the
// conversation key so the client can reopen the original message.

export type StarredEntry = {
  readonly userId: string;
  readonly messageId: string;
  readonly conversationKey: string;
  readonly starredAt: number;
};

export class StarredStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS starred_messages (
        user_id          TEXT NOT NULL,
        message_id       TEXT NOT NULL,
        conversation_key TEXT NOT NULL,
        starred_at       INTEGER NOT NULL,
        PRIMARY KEY (user_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_starred_user ON starred_messages(user_id, starred_at);
    `);
  }

  star(userId: string, messageId: string, conversationKey: string): void {
    this.#db.run(
      'INSERT OR REPLACE INTO starred_messages (user_id, message_id, conversation_key, starred_at) VALUES (?, ?, ?, ?)',
      [userId, messageId, conversationKey, Date.now()],
    );
  }

  unstar(userId: string, messageId: string): void {
    this.#db.run('DELETE FROM starred_messages WHERE user_id = ? AND message_id = ?', [
      userId,
      messageId,
    ]);
  }

  isStarred(userId: string, messageId: string): boolean {
    const row = this.#db
      .query('SELECT 1 FROM starred_messages WHERE user_id = ? AND message_id = ? LIMIT 1')
      .get(userId, messageId);
    return row !== undefined && row !== null;
  }

  list(userId: string): StarredEntry[] {
    const rows = this.#db
      .query(
        'SELECT user_id, message_id, conversation_key, starred_at FROM starred_messages WHERE user_id = ? ORDER BY starred_at DESC',
      )
      .all(userId) as {
      user_id: string;
      message_id: string;
      conversation_key: string;
      starred_at: number;
    }[];
    return rows.map((r) => ({
      userId: r.user_id,
      messageId: r.message_id,
      conversationKey: r.conversation_key,
      starredAt: r.starred_at,
    }));
  }

  // Item 15.2: stars live in a purged conversation.
  purgeConversation(conversationKey: string): void {
    this.#db.run('DELETE FROM starred_messages WHERE conversation_key = ?', [conversationKey]);
  }

  destroy(): void {
    this.#db.close();
  }
}
