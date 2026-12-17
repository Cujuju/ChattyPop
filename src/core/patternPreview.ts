import type { ContentKind } from '@shared/messageContent';
import { prepareText } from '@shared/patternMatch';
import type { TextMatch, PatternPreview } from '@shared/keywordPattern';
import type { RulePlaces } from '@shared/rules';
import { MS_PER_DAY } from '@shared/units';
import type { Db } from './db';
import { inPlacesSql } from './queries/channelScope';
import { containsAnySql } from './queries/messageContent';
import type { TextMessage } from './arrival';
import { HAS_RULE_TEXT_SQL, TEXT_MESSAGE_COLUMNS } from './queries/messageText';
import { displayNameSql } from './queries/names';
import { factsReader } from './rules/compile';
import { visibleMessageSql } from './queries/privacy';
import { snippet } from './queries/snippet';

/** How far back the Topics editor's "check the archive" looks: recent enough to be quick, long enough to judge a pattern. */
const PREVIEW_DAYS = 30;
/** Messages tested at most, newest first; bounds the check on a very busy archive. */
const PREVIEW_SCAN_MAX = 20_000;
/** Matches listed; the count covers all of them. */
const PREVIEW_HITS = 25;

/** Previews recent archived pattern matches in a rule's Where, as the rule scopes it. Null contains means unrestricted; invalid regex throws as on save. */
export function previewPattern(db: Db, pattern: string | TextMatch, where: RulePlaces, contains: ContentKind[] | null, now = Date.now()): PatternPreview {
  const sinceTs = now - PREVIEW_DAYS * MS_PER_DAY;
  if (typeof pattern === 'string' && !pattern.trim()) return { hits: [], matched: 0, scanned: 0, sinceTs };
  const prepared = prepareText(typeof pattern === 'string' ? { pattern, spec: null } : pattern);
  const scope = inPlacesSql('m.channel_id', where);
  const rows = db
    .prepare(
      `SELECT ${TEXT_MESSAGE_COLUMNS}, c.name AS channelName, ${displayNameSql('m.author_id', 'm.channel_id')} AS authorName
       FROM messages m JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.author_id
       WHERE m.ts >= ? AND ${visibleMessageSql('m')} AND ${HAS_RULE_TEXT_SQL} ${scope ? `AND ${scope.sql}` : ''} ${contains?.length ? `AND ${containsAnySql(contains)}` : ''}
       ORDER BY m.ts DESC LIMIT ?`,
    )
    .all(sinceTs, ...(scope?.params ?? []), PREVIEW_SCAN_MAX) as (TextMessage & { channelName: string; authorName: string })[];
  const facts = factsReader(db);
  const matching = rows.flatMap((r) => {
    const f = facts(r);
    return f.checkText(prepared, now) ? [{ ...r, readable: f.readableText() }] : [];
  });
  return {
    hits: matching.slice(0, PREVIEW_HITS).map((r) => ({ messageId: r.id, channelId: r.channelId, channelName: r.channelName, authorName: r.authorName, ts: r.ts, text: snippet(r.readable, prepared.re) })),
    matched: matching.length,
    scanned: rows.length,
    sinceTs,
  };
}
