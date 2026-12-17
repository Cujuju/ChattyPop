import type { ContentKind } from '@shared/messageContent';
import { prepareText } from '@shared/patternMatch';
import type { TextMatch, PatternPreview } from '@shared/keywordPattern';
import type { RulePlaces } from '@shared/rules';
import { MS_PER_DAY } from '@shared/units';
import type { Db } from './db';
import { inPlacesSql } from './queries/channelScope';
import { containsAnySql } from './queries/messageContent';
import { MESSAGE_TEXT_SQL } from './queries/messageText';
import { displayNameSql } from './queries/names';
import { readableText } from './queries/readableText';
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
  const { re, check } = prepareText(typeof pattern === 'string' ? { pattern, spec: null } : pattern);
  const scope = inPlacesSql('m.channel_id', where);
  const rows = db
    .prepare(
      `SELECT m.id, m.channel_id AS channelId, c.name AS channelName, ${displayNameSql('m.author_id', 'm.channel_id')} AS authorName, m.ts, ${MESSAGE_TEXT_SQL} AS content
       FROM messages m JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.author_id
       WHERE m.ts >= ? AND ${visibleMessageSql('m')} AND ${MESSAGE_TEXT_SQL} != '' ${scope ? `AND ${scope.sql}` : ''} ${contains?.length ? `AND ${containsAnySql(contains)}` : ''}
       ORDER BY m.ts DESC LIMIT ?`,
    )
    .all(sinceTs, ...(scope?.params ?? []), PREVIEW_SCAN_MAX) as { id: string; channelId: string; channelName: string; authorName: string; ts: number; content: string }[];
  // As rules match: the text as written, or as read (MessageFacts.readableText); hits show it as read.
  const matching = rows.map((r) => ({ ...r, readable: readableText(db, r.channelId, r.content) })).filter((r) => !check(r.content, now).reason || !check(r.readable, now).reason);
  return {
    hits: matching.slice(0, PREVIEW_HITS).map((r) => ({ messageId: r.id, channelId: r.channelId, channelName: r.channelName, authorName: r.authorName, ts: r.ts, text: snippet(r.readable, re) })),
    matched: matching.length,
    scanned: rows.length,
    sinceTs,
  };
}
