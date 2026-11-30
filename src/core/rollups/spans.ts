import { reconcileDefinition } from './definitions';
import type { Db } from '../db';
import { MS_PER_S } from '@shared/units';
import { installSpanInputs, SPAN_PENDING_LAST_DAY } from './spanInputs';

const SPAN_MESSAGE_COLUMNS = ['channel_id', 'ts', 'content', 'author_id', 'deleted_at', 'pruned_at'];

/** Durable nonlocal invalidation covers merged runs and every possible opener after a deletion splits a run. */
export function installSpanTriggers(db: Db, id: string, table: string, columns: object, span: { start: string; end: string; paddingMs: number }): void {
  installSpanInputs(db);
  if (!Object.hasOwn(columns, span.start) || !Object.hasOwn(columns, span.end) || !Number.isSafeInteger(span.paddingMs) || span.paddingMs < 0) throw new Error('Invalid rollup span');
  const prefix = table.replace(/_v\d+$/, '_v');
  const old = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name GLOB ?").all(`${prefix}*_span_*`) as { name: string }[];
  for (const trigger of old) if (!trigger.name.startsWith(`${table}_span_`)) db.exec(`DROP TRIGGER "${trigger.name.replace(/"/g, '""')}"`);
  reconcileDefinition(db, `${table}/span/index`, `CREATE INDEX IF NOT EXISTS "${table}_span" ON "${table}" (channel_id, "${span.end}", "${span.start}")`);
  const mark = (alias: string) => `INSERT INTO rollup_span_generations(rollup, channel_id) VALUES ('${id}', ${alias}.channel_id)
      ON CONFLICT(rollup, channel_id) DO UPDATE SET revision = revision + 1;
    INSERT INTO rollup_span_inputs(rollup, channel_id, day)
      VALUES ('${id}', ${alias}.channel_id, date(${alias}.ts / ${MS_PER_S}, 'unixepoch'))
      ON CONFLICT(rollup, channel_id, day) DO NOTHING;
    INSERT INTO rollup_span_dirty(rollup, channel_id, first_day, last_day)
      VALUES ('${id}', ${alias}.channel_id, '', '${SPAN_PENDING_LAST_DAY}')
      ON CONFLICT(rollup, channel_id, first_day, last_day) DO NOTHING;`;
  const missing = (alias: string) => `NOT EXISTS (SELECT 1 FROM rollup_span_inputs WHERE rollup = '${id}'
    AND channel_id = ${alias}.channel_id AND day = date(${alias}.ts / ${MS_PER_S}, 'unixepoch'))`;
  const changed = SPAN_MESSAGE_COLUMNS.map((column) => `old.${column} IS NOT new.${column}`).join(' OR ');
  const moved = '(old.channel_id IS NOT new.channel_id OR old.ts IS NOT new.ts)';
  for (const [operation, body] of [['insert', mark('new')], ['delete', mark('old')], ['update', mark('old') + mark('new')]] as const) {
    const event = operation === 'update' ? `UPDATE OF ${SPAN_MESSAGE_COLUMNS.join(', ')}` : operation.toUpperCase();
    const when = operation === 'update' ? `(${changed}) AND (${missing('old')} OR (${moved} AND ${missing('new')}))`
      : missing(operation === 'delete' ? 'old' : 'new');
    reconcileDefinition(db, `${table}/span/${operation}`, `CREATE TRIGGER IF NOT EXISTS "${table}_span_${operation}" AFTER ${event} ON messages WHEN ${when} BEGIN ${body} END`);
  }
}

/** A continuation can arrive before its opener has any stored run to invalidate. */
export function spanGeneration(db: Db, id: string, channelId: string): number {
  return db.prepare('SELECT revision FROM rollup_span_generations WHERE rollup = ? AND channel_id = ?').pluck().get(id, channelId) as number | undefined ?? 0;
}
