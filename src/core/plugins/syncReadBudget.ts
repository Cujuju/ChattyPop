import type { Db } from '../db';

/** A served call may perform at most one display frame of synchronous Core work. */
export const CORE_SYNC_CALL_BUDGET_MS = 16;
/** Lookup exceptions may return at most one small UI page; larger collections belong in the read process. */
export const CORE_SYNC_READ_ROWS_MAX = 64;
/** Verdicts kept per database: providers use a few fixed statements, and one that writes values into its SQL can't grow this. */
const VERDICTS_MAX = 256;
/** By SQL text, for one version of the schema; providers prepare the same few again per message. */
const verdicts = new WeakMap<Db, { schema: number; bySource: Map<string, boolean> }>();
/** With these the plan also depends on the bound value: a pattern that starts with a wildcard scans. */
const PLANNED_BY_VALUE = /\b(?:LIKE|GLOB)\b/i;

/** Exceptions require indexed seeks without aggregates or table enumeration. Row and elapsed budgets fence the returned page. */
export function pointLookup(db: Db, source: string, params: unknown[]): boolean {
  if (PLANNED_BY_VALUE.test(source)) return seeksOnly(db, source, params);
  const schema = db.pragma('schema_version', { simple: true }) as number;
  let known = verdicts.get(db);
  if (known?.schema !== schema) verdicts.set(db, (known = { schema, bySource: new Map() }));
  let verdict = known.bySource.get(source);
  if (verdict === undefined) {
    if (known.bySource.size >= VERDICTS_MAX) known.bySource.clear();
    known.bySource.set(source, (verdict = seeksOnly(db, source, params)));
  }
  return verdict;
}

function seeksOnly(db: Db, source: string, params: unknown[]): boolean {
  const instructions = db.prepare(`EXPLAIN ${source}`).all(...params) as { opcode: string }[];
  if (instructions.some(({ opcode }) => /^(?:AggStep|Count)$/.test(opcode))) return false;
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${source}`).all(...params) as { detail: string }[];
  return !plan.some(({ detail }) => /\bSCAN\b/.test(detail) && !/\b(?:CONSTANT ROW|json_each)\b/.test(detail));
}
