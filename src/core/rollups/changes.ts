import type { Db } from '../db';
import { MS_PER_S } from '@shared/units';

const EXPAND_BATCH_SIZE = 128; // Bound Core's dirty-row fan-out and yield between batches.

export function installRollupChanges(db: Db): void {
  const createQueue = `CREATE TABLE IF NOT EXISTS rollup_changes (
    channel_id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(channel_id, day, kind)) WITHOUT ROWID;`;
  db.exec(`CREATE TABLE IF NOT EXISTS rollup_kinds (rollup TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (rollup, kind));
    ${createQueue}`);
  if (db.prepare("SELECT wr FROM pragma_table_list('rollup_changes') WHERE schema = 'main'").pluck().get() === 0) {
    // Keep the queue name stable for existing views and triggers, and copy pending marks in the same transaction.
    db.transaction(() => db.exec(`CREATE TABLE rollup_changes_migration AS SELECT channel_id, day, kind FROM rollup_changes;
      DROP TABLE rollup_changes;
      ${createQueue}
      INSERT INTO rollup_changes SELECT channel_id, day, kind FROM rollup_changes_migration;
      DROP TABLE rollup_changes_migration;`))();
  }
}

/** Marks the days of the messages `messageIds` (SQL) selects as holding changed links; without a rollup store there is nothing to mark. */
export function noteLinkDays(db: Db, messageIds: string): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'rollup_changes'").get()) return;
  db.exec(`INSERT OR IGNORE INTO rollup_changes(channel_id, day, kind)
    SELECT DISTINCT channel_id, date(ts / ${MS_PER_S}, 'unixepoch'), 'links' FROM messages WHERE id IN (${messageIds})`);
}

/** An unexpanded mark is already dirty, including while a helper computes an older snapshot. */
export const pendingChangesSql = (rollup: string, channel?: string, day?: string, first?: string, channels?: string): string => `EXISTS (
  SELECT 1 FROM rollup_changes c JOIN rollup_kinds k ON k.kind = c.kind WHERE k.rollup = ${rollup}
    ${channel ? `AND c.channel_id = ${channel}` : ''} ${day ? `AND c.day = ${day}` : ''}
    ${first ? `AND (${first} IS NULL OR c.day >= ${first})` : ''}
    ${channels ? `AND (${channels} IS NULL OR c.channel_id IN (SELECT value FROM json_each(${channels})))` : ''})`;

/** Expansion and acknowledgement share a writer transaction; duplicate marks need no per-message revision update. */
export function expandRollupChanges(db: Db): boolean {
  const rows = db.prepare('SELECT channel_id, day, kind FROM rollup_changes LIMIT ?').all(EXPAND_BATCH_SIZE) as { channel_id: string; day: string; kind: string }[];
  if (!rows.length) return false;
  const mark = db.prepare(`INSERT INTO rollup_dirty(rollup, channel_id, day)
    SELECT rollup, ?, ? FROM rollup_kinds WHERE kind = ?
    ON CONFLICT(rollup, channel_id, day) DO UPDATE SET revision = revision + 1`);
  const remove = db.prepare('DELETE FROM rollup_changes WHERE channel_id = ? AND day = ? AND kind = ?');
  db.transaction(() => {
    for (const row of rows) {
      mark.run(row.channel_id, row.day, row.kind);
      remove.run(row.channel_id, row.day, row.kind);
    }
  })();
  return true;
}

export async function seedRollupChanges(db: Db, signal: AbortSignal): Promise<void> {
  while (expandRollupChanges(db)) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    signal.throwIfAborted();
  }
}
