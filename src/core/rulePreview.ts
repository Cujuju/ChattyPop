// The rule editor's archive check: a draft rule's conditions decided on recent messages as the engine decides them.
import type { RawUser } from '@shared/discord';
import type { ContentKind } from '@shared/messageContent';
import type { RulePreview, RulePreviewHit, RuleSpec } from '@shared/rules';
import { validateRuleConditions } from '@shared/ruleSpec';
import { textMarks } from '@shared/textMarks';
import { MS_PER_DAY } from '@shared/units';
import type { Db } from './db';
import type { TextMessage } from './arrival';
import { inPlacesSql } from './queries/channelScope';
import { containsAnySql } from './queries/messageContent';
import { TEXT_MESSAGE_COLUMNS } from './queries/messageText';
import { displayNameSql } from './queries/names';
import { visibleMessageSql } from './queries/privacy';
import { snippet, type SnippetTarget } from './queries/snippet';
import {
  compileSpec,
  directMatch,
  factsReader,
  matchContext,
  narrowPasses,
  questionMatch,
  scopePasses,
  type CompiledRule,
  type MessageFacts,
} from './rules/compile';
import type { RuleKinds } from './rules/kinds';

/** How far back the check looks: recent enough to be quick, long enough to judge a rule. */
const PREVIEW_DAYS = 30;
/** Messages tested at most, newest first; bounds the check on a very busy archive. */
const PREVIEW_SCAN_MAX = 20_000;
/** Matches listed; the counts cover all of them. */
const PREVIEW_HITS = 25;
/** A draft has no stored row; its id only names a Jev question, which the check never asks. */
const DRAFT_ROW = { id: 0, name: '', armed_at: 0, discord_send: 0, builtin: null };

type Row = TextMessage & { channelName: string; authorName: string };

/**
 * Recent archived messages the draft's scope, filters and matches (any or all) hold for, newest first. A match that asks
 * Jev counts its candidates apart. An invalid draft throws the message saving it would.
 */
export function previewRule(db: Db, kinds: RuleKinds, spec: RuleSpec, self: RawUser | null, now = Date.now()): RulePreview {
  validateRuleConditions(spec, kinds.kindOf);
  const unavailable = kinds.unavailableRule(spec);
  if (unavailable) throw new Error(unavailable);
  const r = compileSpec(DRAFT_ROW, spec, kinds);
  const sinceTs = now - PREVIEW_DAYS * MS_PER_DAY;
  const contains = spec.narrow.find((p) => p.type === 'contains')?.config as ContentKind[] | undefined;
  const scope = inPlacesSql('m.channel_id', spec.gates);
  const rows = db
    .prepare(
      `SELECT ${TEXT_MESSAGE_COLUMNS}, c.name AS channelName, ${displayNameSql('m.author_id', 'm.channel_id')} AS authorName
       FROM messages m JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.author_id
       WHERE m.ts >= ? AND ${visibleMessageSql('m')} ${scope ? `AND ${scope.sql}` : ''} ${contains?.length ? `AND ${containsAnySql(contains)}` : ''}
       ORDER BY m.ts DESC LIMIT ?`,
    )
    .all(sinceTs, ...(scope?.params ?? []), PREVIEW_SCAN_MAX) as Row[];
  const facts = factsReader(db);
  const hits: RulePreviewHit[] = [];
  let matched = 0;
  let asked = 0;
  for (const row of rows) {
    const f = facts(row);
    if (!scopePasses(r, f) || !narrowPasses(r, f)) continue;
    const direct = directMatch(r, f, self) !== null;
    if (!direct && !questionMatch(r, f, self)) continue;
    if (direct) matched++;
    else asked++;
    if (hits.length < PREVIEW_HITS) hits.push(hitOf(r, f, row, !direct, self));
  }
  return { hits, matched, asked, scanned: rows.length, sinceTs };
}

/** One listed message, its snippet centred on the first match and marked with every match's words. */
function hitOf(r: CompiledRule, f: MessageFacts, row: Row, jev: boolean, self: RawUser | null): RulePreviewHit {
  const ctx = matchContext(r, f, self);
  const targets = r.matches
    .map((p) => p.direct?.(p.config, ctx)?.highlight ?? p.question?.(p.config, ctx)?.highlight ?? null)
    .filter((t): t is NonNullable<SnippetTarget> => !!t);
  const text = snippet(f.readableText(), targets[0] ?? null);
  return {
    messageId: row.id,
    channelId: row.channelId,
    channelName: row.channelName,
    authorName: row.authorName,
    ts: row.ts,
    text,
    marks: textMarks(targets, text),
    jev,
  };
}

