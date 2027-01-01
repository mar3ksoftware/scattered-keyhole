import type { Database } from 'bun:sqlite';

export type NotificationPref = {
  readonly userId: string;
  readonly conversationKey: string;
  readonly muted: boolean;
  readonly mentionOnly: boolean;
};

export class NotificationPrefsStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS notification_prefs (
        user_id          TEXT NOT NULL,
        conversation_key TEXT NOT NULL,
        muted            INTEGER NOT NULL DEFAULT 0,
        mention_only     INTEGER NOT NULL DEFAULT 0,
        updated_at       INTEGER NOT NULL,
        PRIMARY KEY (user_id, conversation_key)
      );
    `);
  }

  get(userId: string, conversationKey: string): NotificationPref {
    const row = this.#db
      .query(
        'SELECT muted, mention_only FROM notification_prefs WHERE user_id = ? AND conversation_key = ?',
      )
      .get(userId, conversationKey) as { muted: number; mention_only: number } | undefined;
    return {
      userId,
      conversationKey,
      muted: row?.muted === 1,
      mentionOnly: row?.mention_only === 1,
    };
  }

  set(userId: string, conversationKey: string, muted: boolean, mentionOnly: boolean): void {
    this.#db.run(
      'INSERT OR REPLACE INTO notification_prefs (user_id, conversation_key, muted, mention_only, updated_at) VALUES (?, ?, ?, ?, ?)',
      [userId, conversationKey, muted ? 1 : 0, mentionOnly ? 1 : 0, Date.now()],
    );
  }

  // Item 15.2: mute/mention prefs die with a purged conversation.
  purgeConversation(conversationKey: string): void {
    this.#db.run('DELETE FROM notification_prefs WHERE conversation_key = ?', [conversationKey]);
  }

  destroy(): void {
    this.#db.close();
  }
}
