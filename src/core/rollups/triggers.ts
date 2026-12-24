import { installMetadataTriggers } from './metadata';
import { reconcileDefinition } from './definitions';
import type { Db } from '../db';
import { MS_PER_S } from '@shared/units';
import { installRollupChanges } from './changes';

const MESSAGE_COLUMNS = ['content', 'channel_id', 'ts', 'deleted_at', 'pruned_at', 'author_id', 'edited_ts', 'raw_json'];
const payloadWithoutVotes = (row: string): string => `json_remove(${row}.raw_json, '$.reactions', '$.poll')`;
/**
 * SQL true when a payload changes as an edit does: its embeds or flags, say. Reactions and polls have their own change kinds,
 * and only lossless compression writes a BLOB.
 */
const PAYLOAD_EDITED = `CASE WHEN old.raw_json IS new.raw_json OR typeof(new.raw_json) = 'blob' THEN 0
  WHEN json_valid(old.raw_json) AND json_valid(new.raw_json) THEN ${payloadWithoutVotes('old')} IS NOT ${payloadWithoutVotes('new')} ELSE 1 END`;

/** Durable invalidation includes both sides when a message, attachment, first link share or mention moves between partitions. */
export function installRollupTriggers(db: Db): void {
  installMetadataTriggers(db);
  installRollupChanges(db);
  for (const [table, channel, ts, kind] of [
    ['messages', 'channel_id', 'ts', 'messages'], ['attachments', 'channel_id', 'ts', 'attachments'],
    ['links', 'first_channel_id', 'first_ts', 'links'], ['message_mentions', 'channel_id', 'ts', 'mentions'],
  ] as const) {
    const day = (row: string) => `date(${row}.${ts} / ${MS_PER_S}, 'unixepoch')`;
    const timestampPresent = (row: string) => `${row}.${ts} IS NOT NULL`;
    const nullableTimestamp = table === 'attachments';
    const mark = (row: string, kinds: string[], where?: string) => {
      const keys = kinds.map((value) => `${row}.${channel}, ${day(row)}, '${value}'`);
      const source = where ? keys.map((key) => `SELECT ${key} WHERE ${where}`).join(' UNION ALL ')
        : `VALUES ${keys.map((key) => `(${key})`).join(', ')}`;
      return `INSERT INTO rollup_changes(channel_id, day, kind) ${source}
        ON CONFLICT(channel_id, day, kind) DO NOTHING;`;
    };
    const missing = (row: string, kinds: string[]) => `(${nullableTimestamp ? `${timestampPresent(row)} AND ` : ''}(
      ${kinds.map((value) => `NOT EXISTS (SELECT 1 FROM rollup_changes WHERE channel_id = ${row}.${channel}
        AND day = ${day(row)} AND kind = '${value}')`).join(' OR ')}))`;
    const moved = `(old.${channel} IS NOT new.${channel} OR old.${ts} IS NOT new.${ts})`;
    const hasNewKey = nullableTimestamp ? `${moved} AND ${timestampPresent('new')}` : moved;
    const changed = kind === 'messages' ? ['edits', 'deletes'] : [kind];
    const columns = table === 'messages' ? MESSAGE_COLUMNS : db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table) as string[];
    const updateColumns = table === 'messages' ? ` OF ${columns.join(', ')}` : '';
    const changedRow = columns.map((column) => table === 'messages' && column === 'raw_json' ? PAYLOAD_EDITED : `old."${column}" IS NOT new."${column}"`).join(' OR ');
    reconcileDefinition(db, `rollup/${table}`, `CREATE TRIGGER IF NOT EXISTS rollup_${table}_insert AFTER INSERT ON ${table}
      ${nullableTimestamp ? `WHEN ${timestampPresent('new')}` : ''}
      BEGIN ${mark('new', [kind])} END;
      CREATE TRIGGER IF NOT EXISTS rollup_${table}_update AFTER UPDATE${updateColumns} ON ${table} WHEN (${changedRow})
        AND (${missing('old', changed)} OR (${moved} AND ${missing('new', changed)}))
      BEGIN ${mark('old', changed, nullableTimestamp ? timestampPresent('old') : undefined)} ${mark('new', changed, hasNewKey)} END;
      CREATE TRIGGER IF NOT EXISTS rollup_${table}_delete AFTER DELETE ON ${table}
      ${nullableTimestamp ? `WHEN ${timestampPresent('old')}` : ''}
      BEGIN ${mark('old', table === 'messages' ? ['deletes'] : [kind])} END;`);
  }
}
