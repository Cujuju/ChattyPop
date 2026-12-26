import { asksJev } from '@shared/ruleKinds';
// Rules as stored, their runs, and each action's outcome: the stored side of the rule engine.
import type { Rule, RuleInput, RuleLimit, RuleOutcome, RuleRun, RuleSpec } from '@shared/rules';
import { newRuleInput, parseRuleSpec, upgradeRuleSpec, validateRuleInput } from '@shared/ruleSpec';
import { ruleUnavailable, switchState } from '@shared/ruleAvailability';
import { taskFailed, taskSucceeded } from '../coreTask';
import { getSetting } from '../db';
import { TIMED_ATTEMPTS_MAX, TIMED_CATCH_UP_PREFIX, TIMED_RUN_ACTION_MARK, TIMED_RUN_PREFIX } from '@shared/ruleTime';
import { textOrNull } from '@shared/normalize';
import { snippet } from '../queries/snippet';
import type { Db } from '../db';
import { rawJsonSql } from '../queries/messageContent';
import { mentionsFrom } from '../queries/messageExtras';
import { displayNameSql } from '../queries/names';
import { MESSAGE_TEXT_SQL, RULE_LINKED_TEXT_SQL } from '../queries/messageText';
import { noHiddenRefSql, visibleMessageRefSql } from '../queries/privacy';

/** Rule columns as stored in the archive database. */
export interface RuleRow {
  id: number;
  name: string;
  /** RuleSpec as JSON. */
  spec: string;
  enabled: number;
  position: number;
  armed_at: number;
  discord_send: number;
  created_at: number;
  builtin: string | null;
  list_group: string | null;
}

/** A stored rule ready to run: its spec read, or why it can't be. */
export interface LoadedRule {
  row: RuleRow;
  spec: RuleSpec | null;
  error: string | null;
}

/** Reads a stored rule, retaining a parse error when its structure is invalid. */
export function loadRule(row: RuleRow): LoadedRule {
  try {
    return { row, spec: parseRuleSpec(row.spec, row.builtin), error: null };
  } catch (err) {
    return { row, spec: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** An unreadable rule's spec as far as it parses, so the editor can show it; a new rule's when it doesn't. */
function storedShape(json: string, builtin: string | null): RuleSpec {
  try {
    return upgradeRuleSpec(json, builtin);
  } catch {
    try {
      return JSON.parse(json) as RuleSpec;
    } catch {
      return newRuleInput().spec;
    }
  }
}

/** A rule's readable spec; null when it is gone or can't be read. */
export function storedSpec(db: Db, id: number): RuleSpec | null {
  const row = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
  return row ? loadRule(row).spec : null;
}

/** The id of the rule stored under a managed key, or null. */
export function managedRuleId(db: Db, key: string): number | null {
  const row = db.prepare('SELECT id FROM rules WHERE builtin = ?').get(key) as { id: number } | undefined;
  return row?.id ?? null;
}

/** Every rule in run order. */
export const ruleRows = (db: Db): RuleRow[] =>
  db.prepare('SELECT * FROM rules ORDER BY position, id').all() as RuleRow[];

/** Every rule with how often it fired, in run order. A rule whose spec can't be read keeps its stored JSON's shape where possible. */
export function listRules(db: Db): Rule[] {
  const stats = new Map(
    (
      db.prepare('SELECT rule_id AS id, COUNT(*) AS fired, MAX(at) AS last FROM rule_runs WHERE limited = 0 GROUP BY rule_id').all() as {
        id: number;
        fired: number;
        last: number;
      }[]
    ).map((s) => [s.id, s]),
  );
  return ruleRows(db).map((row) => {
    const { spec, error } = loadRule(row);
    const s = stats.get(row.id);
    return {
      id: row.id,
      name: row.name,
      enabled: row.enabled === 1,
      discordSend: row.discord_send === 1,
      spec: spec ?? storedShape(row.spec, row.builtin),
      position: row.position,
      armedAt: row.armed_at,
      createdAt: row.created_at,
      builtin: row.builtin,
      group: row.list_group,
      // The switch alone: the engine's kinds add a plugin that failed to start (RuleService).
      error: error ?? (spec ? ruleUnavailable(spec, (id) =>
        switchState(!((getSetting(db, 'plugins.disabled') as string[] | undefined) ?? []).includes(id))) : null),
      fired: s?.fired ?? 0,
      lastFiredAt: s?.last ?? null,
    };
  });
}

/** Stores a new rule, last in run order and armed at `armedAt` (now by default); returns its id. Throws with a message for the editor. */
export function insertRule(db: Db, input: RuleInput, now: number, builtin: string | null = null, armedAt = now): number {
  validateRuleInput(input, builtin);
  const position = (db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM rules').get() as { p: number }).p;
  return Number(
    db
      .prepare(
        'INSERT INTO rules (name, spec, enabled, position, armed_at, discord_send, created_at, builtin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.name.trim(),
        JSON.stringify(input.spec),
        input.enabled ? 1 : 0,
        position,
        armedAt,
        input.discordSend ? 1 : 0,
        now,
        builtin,
      ).lastInsertRowid,
  );
}

/** What an edit changed that stored matches depend on. */
export interface RuleEdit {
  /** What Jev is asked (meaning, the owner's question) or who it's asked about: its stored answers and Jev alerts go. */
  jevChanged: boolean;
  matchChanged: boolean;
}

/** What starts a rule. A timed trigger's kinds share a type but count from different moments; another time of day or interval is the same trigger. */
const triggerKind = ({ type, config }: RuleSpec['trigger']): string => `${type}:${(config as { kind?: unknown } | null)?.kind ?? ''}`;

/** Re-enabling a rule, or changing what triggers it, re-arms it: it acts on nothing from before. Built-in on/off remains controlled by its Jev switch. */
export function updateRule(db: Db, id: number, input: RuleInput, now: number): RuleEdit {
  const old = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
  if (!old) throw new Error('That rule no longer exists.');
  validateRuleInput(input, old.builtin);
  const previous = loadRule(old).spec;
  if (old.builtin && ['trigger', 'match', 'narrow'].some((key) =>
    JSON.stringify(previous?.[key as keyof RuleSpec]) !== JSON.stringify(input.spec[key as keyof RuleSpec])))
    throw new Error('A managed rule keeps its trigger, match and narrowing.');
  const enabled = old.builtin ? old.enabled === 1 : input.enabled;
  const running = old.enabled === 1 && previous !== null && triggerKind(previous.trigger) === triggerKind(input.spec.trigger);
  const armedAt = running || !enabled ? old.armed_at : now;
  db.prepare('UPDATE rules SET name = ?, spec = ?, enabled = ?, armed_at = ?, discord_send = ? WHERE id = ?').run(
    input.name.trim(),
    JSON.stringify(input.spec),
    enabled ? 1 : 0,
    armedAt,
    input.discordSend ? 1 : 0,
    id,
  );
  const was = loadRule(old).spec;
  return {
    jevChanged: questionSignature(was) !== questionSignature(input.spec),
    matchChanged:
      JSON.stringify([was?.match, !!was?.matchAll, was?.narrow, was?.gates]) !==
      JSON.stringify([input.spec.match, !!input.spec.matchAll, input.spec.narrow, input.spec.gates]),
  };
}

/** Lists the rules under `group` (trimmed; blank = ungrouped). */
export function setRuleGroup(db: Db, ids: readonly number[], group: string | null): void {
  const update = db.prepare('UPDATE rules SET list_group = ? WHERE id = ?');
  const name = textOrNull(group);
  db.transaction(() => {
    for (const id of ids) update.run(name, id);
  })();
}

/** Deletes a rule and its cascading run records. */
export function deleteRule(db: Db, id: number): void {
  db.prepare('DELETE FROM rules WHERE id = ?').run(id); // runs cascade
}

/**
 * Claims one event for a rule; returns the run id, or null when the rule already fired on it or is deleted or off.
 * `windowUntil`: where a timed run's window ends. `limited`: past the rule's limit, so it doesn't count toward it.
 */
export function claimRun(
  db: Db,
  ruleId: number,
  eventKey: string,
  m: { id: string; channelId: string } | null,
  live: boolean,
  now: number,
  windowUntil: number | null = null,
  limited = false,
): number | null {
  // Checked in the insert, so a caller holding an old compiled rule can't claim for it.
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO rule_runs (rule_id, event_key, message_id, channel_id, live, at, window_until, limited)
       SELECT @ruleId, @eventKey, @messageId, @channelId, @live, @now, @windowUntil, @limited WHERE EXISTS (SELECT 1 FROM rules WHERE id = @ruleId AND enabled = 1)`,
    )
    .run({
      ruleId,
      eventKey,
      messageId: m?.id ?? null,
      channelId: m?.channelId ?? null,
      live: live ? 1 : 0,
      now,
      windowUntil,
      limited: limited ? 1 : 0,
    });
  return info.changes ? Number(info.lastInsertRowid) : null;
}

/** Whether the rule already ran `limit.runs` times in the `limit.perMs` before `now`; limited runs don't count. */
export const pastLimit = (db: Db, ruleId: number, limit: RuleLimit, now: number): boolean =>
  (db
    .prepare('SELECT COUNT(*) FROM rule_runs WHERE rule_id = ? AND at > ? AND limited = 0')
    .pluck()
    .get(ruleId, now - limit.perMs) as number) >= limit.runs;

/** Releases older builds' timed claims with no outcomes or debts; call before this session claims any. Returns how many. */
export function releaseInterruptedTimedRuns(db: Db): number {
  return db
    .prepare(
      `DELETE FROM rule_runs WHERE substr(event_key, 1, length(@prefix)) = @prefix
         AND NOT EXISTS (SELECT 1 FROM rule_action_runs a WHERE a.run_id = rule_runs.id)
         AND NOT EXISTS (SELECT 1 FROM rule_run_debts d WHERE d.run_id = rule_runs.id)`,
    )
    .run({ prefix: TIMED_RUN_PREFIX }).changes;
}

/** A deleted run is the only foreign key failure here. Other failures must reach diagnostics even when processing continues. */
export function saveRunOutcome(task: string, write: () => void): boolean {
  try {
    write();
    taskSucceeded(task);
    return true;
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') taskFailed(task, error);
    return false;
  }
}

/** Stores or replaces the outcome of one action in a claimed run; `satOut`: its plugin was off, so the run owes it still. */
export function recordOutcome(
  db: Db,
  runId: number,
  actionId: string,
  kind: string,
  outcome: RuleOutcome,
  detail: string | null,
  now: number,
  satOut = false,
): void {
  db.prepare(
    `INSERT INTO rule_action_runs (run_id, action_id, kind, outcome, detail, at, sat_out) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (run_id, action_id) DO UPDATE SET outcome = excluded.outcome, detail = excluded.detail, at = excluded.at, sat_out = excluded.sat_out`,
  ).run(runId, actionId, kind, outcome, detail, now, satOut ? 1 : 0);
}

/** A run in which action `@actionId` sat out. */
const SAT_OUT = `EXISTS (SELECT 1 FROM rule_action_runs a WHERE a.run_id = rule_runs.id AND a.action_id = @actionId AND a.sat_out = 1)`;

/** A timed run's window end; runs stored before it was kept ended when they ran. */
export const WINDOW_END = 'COALESCE(window_until, at)';

/** Timed claims applicable to action `@actionId`, excluding windows its plugin sat out. */
export const TIMED_ACTION_RUN = `rule_id = @ruleId AND substr(event_key, 1, length(@prefix)) = @prefix
  AND (instr(event_key, @mark) = 0 OR substr(event_key, instr(event_key, @mark) + 1) = @actionId) AND NOT ${SAT_OUT}`;

/** Where a timed action’s latest applicable window ended. Excludes pre-trigger-change message runs and runs skipped while its plugin was disabled. */
export function lastTimedRun(db: Db, ruleId: number, actionId: string): number | null {
  const r = db
    .prepare(
      `SELECT MAX(${WINDOW_END}) AS at FROM rule_runs WHERE ${TIMED_ACTION_RUN}`,
    )
    .get({ ruleId, prefix: TIMED_RUN_PREFIX, mark: TIMED_RUN_ACTION_MARK, actionId }) as { at: number | null };
  return r.at;
}

/**
 * Where the window of a timed rule's last run on schedule (any of its actions) ended, or null: an action catching up
 * alone doesn't count, nor a run every action sat out.
 */
export function lastScheduledRun(db: Db, ruleId: number): number | null {
  const r = db
    .prepare(
      `SELECT MAX(${WINDOW_END}) AS at FROM rule_runs WHERE rule_id = @ruleId AND substr(event_key, 1, length(@prefix)) = @prefix
         AND substr(event_key, 1, length(@catchUp)) != @catchUp
         AND (NOT EXISTS (SELECT 1 FROM rule_action_runs a WHERE a.run_id = rule_runs.id AND a.sat_out = 1)
              OR EXISTS (SELECT 1 FROM rule_action_runs a WHERE a.run_id = rule_runs.id AND a.sat_out = 0))`,
    )
    .get({ ruleId, prefix: TIMED_RUN_PREFIX, catchUp: TIMED_CATCH_UP_PREFIX }) as { at: number | null };
  return r.at;
}

/** When this rule's action last ran to completion, or null. */
export function lastDone(db: Db, ruleId: number, actionId: string): number | null {
  const r = db
    .prepare(
      `SELECT MAX(a.at) AS at FROM rule_action_runs a JOIN rule_runs r ON r.id = a.run_id WHERE r.rule_id = ? AND a.action_id = ? AND a.outcome = 'done'`,
    )
    .get(ruleId, actionId) as { at: number | null };
  return r.at;
}

/** Actions of `kind` attempted (done or failed, not skipped) since `sinceTs`, across every rule. */
export const countAttemptsSince = (db: Db, kind: string, sinceTs: number): number =>
  (
    db
      .prepare(`SELECT COUNT(*) AS n FROM rule_action_runs WHERE kind = ? AND outcome != 'skipped' AND at >= ?`)
      .get(kind, sinceTs) as { n: number }
  ).n;

/** How much of a run's message Settings → Rules shows: one line of its table. */
const RUN_SNIPPET_CHARS = 140;

/** A rule's latest runs, newest first, less those about messages privacy mode hides. */
export function ruleRuns(db: Db, ruleId: number, limit: number): RuleRun[] {
  const runs = db
    .prepare(
      `SELECT r.id, r.rule_id AS ruleId, r.message_id AS messageId, r.channel_id AS channelId, c.name AS channelName,
              CASE WHEN m.id IS NULL THEN NULL ELSE ${displayNameSql('m.author_id', 'm.channel_id')} END AS authorName,
              CASE WHEN m.content = '' THEN COALESCE(NULLIF(${RULE_LINKED_TEXT_SQL}, ''),
                CASE WHEN ${noHiddenRefSql(MESSAGE_TEXT_SQL)} THEN ${MESSAGE_TEXT_SQL} END) ELSE m.content END AS content,
              ${rawJsonSql('$.mentions')} AS mentionsJson, r.live, r.at
       FROM rule_runs r LEFT JOIN channels c ON c.id = r.channel_id
       LEFT JOIN messages m ON m.id = r.message_id LEFT JOIN users u ON u.id = m.author_id
       WHERE r.rule_id = ? AND (r.channel_id IS NULL OR ${visibleMessageRefSql('r.channel_id', 'r.message_id')})
       ORDER BY r.at DESC, r.id DESC LIMIT ?`,
    )
    .all(ruleId, limit) as (Omit<RuleRun, 'live' | 'actions' | 'snippet' | 'mentions'> & {
    live: number;
    content: string | null;
    mentionsJson: string | null;
  })[];
  // First-recorded order determines runs. Millisecond timestamps can tie and change after later outcomes.
  const actions = db.prepare(
    `SELECT a.action_id AS actionId, a.kind, a.outcome, a.detail,
            CASE WHEN d.attempts < ${TIMED_ATTEMPTS_MAX} THEN d.retry_at ELSE NULL END AS retryAt
     FROM rule_action_runs a LEFT JOIN rule_run_debts d ON d.run_id = a.run_id AND d.action_id = a.action_id
     WHERE a.run_id = ? ORDER BY a.rowid`,
  );
  return runs.map(({ content, mentionsJson, ...r }) => ({
    ...r,
    snippet: content === null ? null : snippet(content, null, RUN_SNIPPET_CHARS),
    mentions: mentionsFrom(mentionsJson),
    live: r.live === 1,
    actions: actions.all(r.id) as RuleRun['actions'],
  }));
}

/** The question and context whose stored Jev answers must be replaced after an edit. */
export const questionSignature = (s: RuleSpec | null): string =>
  JSON.stringify([
    s?.match.filter((p) => asksJev(p)) ?? null,
    s?.gates.channelIds ?? null,
    s?.narrow.find((p) => p.type === 'contains')?.config ?? null,
  ]);
