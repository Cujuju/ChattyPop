import type { Db } from '../db';

/** A served call may perform at most one display frame of synchronous Core work. */
export const CORE_SYNC_CALL_BUDGET_MS = 16;
/** Lookup exceptions may return at most one small UI page; larger collections belong in the read process. */
export const CORE_SYNC_READ_ROWS_MAX = 64;
/** Verdicts kept per database: a plugin's dynamic SQL cannot grow core memory without bound. */
const LOOKUP_VERDICTS_MAX = 512;
/** By statement text, for one schema version: a dropped or added index changes the plan. */
const verdicts = new WeakMap<Db, { schema: number; bySource: Map<string, boolean> }>();

/** Whether `source` is an indexed lookup, explained once per schema version. Row and elapsed budgets still fence every run. */
export function pointLookup(db: Db, source: string, params: unknown[]): boolean {
  const schema = db.pragma('schema_version', { simple: true }) as number;
  let known = verdicts.get(db);
  if (known?.schema !== schema) verdicts.set(db, known = { schema, bySource: new Map() });
  let verdict = known.bySource.get(source);
  if (verdict === undefined) {
    verdict = explainLookup(db, source, params);
    if (known.bySource.size >= LOOKUP_VERDICTS_MAX) known.bySource.delete(known.bySource.keys().next().value!);
    known.bySource.set(source, verdict);
  }
  return verdict;
}

/** Exceptions require indexed seeks without aggregates or table enumeration. Row and elapsed budgets fence the returned page. */
function explainLookup(db: Db, source: string, params: unknown[]): boolean {
  const instructions = db.prepare(`EXPLAIN ${source}`).all(...params) as { opcode: string }[];
  if (instructions.some(({ opcode }) => /^(?:AggStep|Count)$/.test(opcode))) return false;
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${source}`).all(...params) as { detail: string }[];
  return !plan.some(({ detail }) => /\bSCAN\b/.test(detail) && !/\b(?:CONSTANT ROW|json_each)\b/.test(detail));
}
