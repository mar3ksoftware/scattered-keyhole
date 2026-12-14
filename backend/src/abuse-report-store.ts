import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

// Item 12.4: the abuse mailbox stores salted hashes only — no reporter id,
// no target, no reason text in the clear. The salt is generated per server
// boot by the caller, so rows are unlinkable across restarts and useless
// outside this process.

export type AbuseReportRow = {
  readonly id: string;
  readonly report_hash: string;
  readonly created_at: number;
};

export class AbuseReportStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS abuse_reports (
        id          TEXT PRIMARY KEY,
        report_hash TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_abuse_reports_hash ON abuse_reports(report_hash);
    `);
  }

  report(hash: string, now = Date.now()): void {
    this.#db.run('INSERT INTO abuse_reports (id, report_hash, created_at) VALUES (?, ?, ?)', [
      randomUUID(),
      hash,
      now,
    ]);
  }

  // Rows older than the retention window are dropped on the boot sweep.
  pruneOlderThan(cutoffMs: number, now = Date.now()): void {
    this.#db.run('DELETE FROM abuse_reports WHERE created_at < ?', [now - cutoffMs]);
  }

  // Test/audit helper: every stored row, hashes as written.
  all(): readonly AbuseReportRow[] {
    return this.#db
      .query('SELECT id, report_hash, created_at FROM abuse_reports ORDER BY created_at')
      .all() as AbuseReportRow[];
  }
}
