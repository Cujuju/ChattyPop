// Archive search conditions and FTS results, including registered plugin tokens.
import { SEARCH_MATCH_END, SEARCH_MATCH_START, type SearchHit } from '@shared/contract';
import { mentionedChannelId, mentionedUserId, parseSearchQuery, type HasKind, type IsKind, type SearchSort, type SearchTerm } from '@shared/searchQuery';
import type { Db } from '../db';
import { searchTokenKeys, searchTokenCondition } from '../searchTokens';
import { THREAD_KINDS_SQL } from './channelScope';
import { snippet } from './snippet';
import { CONTENT_SQL, rawJsonSql } from './messageContent';
import { mentionsFrom } from './messageExtras';
import { displayNameSql } from './names';
import { visibleMessageSql } from './privacy';
import { SEARCH_INDEXES, ftsTerm, searchIndexUnion } from './searchIndexes';
import { SETS, denseTerms, measuredTerms, mentionDensitySql, mentionsSql, namedPersonSql, type MentionReads } from './searchMentions';

/**
 * About what a result row shows before it clamps (three lines of the search panel): a text this long or shorter shows
 * whole, its line breaks kept; a longer one as a window this long around its first match.
 */
const RESULT_TEXT_CHARS = 160;
const FIRST_MATCH = new RegExp(SEARCH_MATCH_START);
/** Time direction per sort; relevance has no score without words, so a filter-only search lists newest first. */
const TIME_ORDER: Readonly<Record<SearchSort, 'ASC' | 'DESC'>> = { newest: 'DESC', oldest: 'ASC', relevance: 'DESC' };

/** Literal quoted FTS5 phrases requiring all words; the final, in-progress word may match as a prefix (ftsTerm). */
export function ftsQuery(text: string): string | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return words.map((w, i) => ftsTerm(w, i === words.length - 1)).join(' ');
}

const HAS_CLAUSES: Readonly<Record<HasKind, string>> = {
  link: CONTENT_SQL.link,
  file: CONTENT_SQL.file,
  image: CONTENT_SQL.image,
  video: CONTENT_SQL.video,
  audio: CONTENT_SQL.audio,
  voice: CONTENT_SQL.voice,
  sticker: CONTENT_SQL.sticker,
  poll: CONTENT_SQL.poll,
  forward: CONTENT_SQL.forward,
  embed: `json_array_length(${rawJsonSql('$.embeds')}) > 0`,
};

const IS_CLAUSES: Readonly<Record<IsKind, string>> = {
  edited: 'm.edited_ts IS NOT NULL',
  deleted: 'm.deleted_at IS NOT NULL',
};

/** SQL for the query's operators (see @shared/searchQuery); `words` is the free text left for FTS. */
export interface SearchFilters {
  words: string;
  where: string[];
  params: (string | number)[];
}

/** One operator as SQL over `m` (messages), `c` (its channel) and `u` (its author); `self` is the owner's user id. */
function termSql(t: SearchTerm, self: string | null, probe: boolean): { sql: string; params: (string | number)[] } {
  switch (t.key) {
    case 'from': {
      const id = mentionedUserId(t.value);
      if (id) return { sql: 'm.author_id = ?', params: [id] };
      // Unary + keeps the walk in time order: reading an author's index instead sorts every message a busy poster wrote.
      return namedPersonSql('+m.author_id', t.value);
    }
    case 'mentions':
      return mentionsSql(t, self, probe);
    case 'in': {
      // A channel includes its threads.
      const id = mentionedChannelId(t.value);
      if (id) return { sql: `(c.id = ? OR (c.kind IN (${THREAD_KINDS_SQL}) AND c.parent_id = ?))`, params: [id, id] };
      return {
        sql: `(c.name LIKE ? OR (c.kind IN (${THREAD_KINDS_SQL}) AND c.parent_id IN (SELECT id FROM channels WHERE name LIKE ?)))`,
        params: [`%${t.value}%`, `%${t.value}%`],
      };
    }
    case 'server':
      return { sql: 'c.guild_id IN (SELECT id FROM guilds WHERE name LIKE ?)', params: [`%${t.value}%`] };
    case 'plugin':
      return searchTokenCondition(t.token, t.value);
    case 'has':
      return { sql: HAS_CLAUSES[t.value], params: [] };
    case 'is':
      return { sql: IS_CLAUSES[t.value], params: [] };
    case 'before':
      return { sql: 'm.ts < ?', params: [t.period.start] };
    case 'after':
      return { sql: 'm.ts >= ?', params: [t.period.end] };
    case 'during':
      return { sql: '(m.ts >= ? AND m.ts < ?)', params: [t.period.start, t.period.end] };
  }
}

/**
 * Each term's SQL, ANDed by the caller. A walk reads a negated `mentions:` term as a probe: it keeps nearly every message, so the
 * walk reaches the limit within a few more rows than that.
 */
function termsSql(terms: readonly SearchTerm[], self: string | null, reads: MentionReads = SETS): Pick<SearchFilters, 'where' | 'params'> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const measured: readonly SearchTerm[] = measuredTerms(terms);
  for (const t of terms) {
    const s = termSql(t, self, reads.walk && (t.negated || reads.dense[measured.indexOf(t)] === true));
    // A NULL (an unknown author's missing name) is "no match", so its negation must include the row.
    where.push(t.negated ? `NOT IFNULL(${s.sql}, 0)` : s.sql);
    params.push(...s.params);
  }
  return { where, params };
}

/** Operators that can't apply are left out here; the renderer shows them from the same parse. `self`: the owner's id, for `mentions:me`. */
export function parseSearch(text: string, self: string | null = null): SearchFilters {
  const parsed = parseSearchQuery(text, searchTokenKeys());
  return { words: parsed.words, ...termsSql(parsed.terms, self) };
}

/**
 * Which of a wordless query's measured `mentions:` terms are dense (mentionDensitySql), as one row whose `dense` column is a
 * JSON array in their order; null when the query has words (SETS) or no measured term.
 */
export function mentionDensityStatement(text: string, limit: number, sort: SearchSort, self: string | null): { sql: string; params: (string | number)[] } | null {
  const parsed = parseSearchQuery(text, searchTokenKeys());
  if (ftsQuery(parsed.words)) return null;
  const measured = measuredTerms(parsed.terms);
  return measured.length ? mentionDensitySql(measured, limit, TIME_ORDER[sort], self) : null;
}

export { denseTerms };

/** The keys naming where a search looks; their SQL reads only `c` (the channel). */
const PLACE_KEYS: ReadonlySet<SearchTerm['key']> = new Set(['in', 'server']);

/** The query's `in:` and `server:` terms as SQL over `c` (channels): the channels its search looks in. */
export const placeSql = (text: string): Pick<SearchFilters, 'where' | 'params'> =>
  termsSql(parseSearchQuery(text, searchTokenKeys()).terms.filter((t) => PLACE_KEYS.has(t.key)), null);

/** A hit's text: whole when short, else cut around its first match (or from its start) with tokens, links and URLs whole. */
const resultText = (text: string): string => (text.length <= RESULT_TEXT_CHARS ? text : snippet(text, FIRST_MATCH, RESULT_TEXT_CHARS));

/** A hit as selected: its mentions still JSON, its text uncut, its removal time or null, and its bm25 score when words were searched. */
export type HitRow = Omit<SearchHit, 'mentions' | 'prunedAt'> & { mentionsJson: string | null; prunedAt: number | null; score?: number };

/** A search as one read-only statement, and how its rows become hits; null when the query asks for nothing. */
export interface SearchStatement {
  sql: string;
  params: (string | number)[];
  hits: (rows: readonly HitRow[]) => SearchHit[];
}

const toHits = (rows: readonly HitRow[]): SearchHit[] =>
  rows.map(({ mentionsJson, prunedAt, score: _score, ...hit }) => ({
    ...hit, snippet: resultText(hit.snippet ?? ''), mentions: mentionsFrom(mentionsJson), ...(prunedAt === null ? {} : { prunedAt }),
  }));

/**
 * The first `limit` matches in `sort` order: by time, or best first (bm25) when there are words to score. `dense`: the answer
 * of mentionDensityStatement for the same text, limit, sort and owner.
 */
export function searchStatement(text: string, limit: number, sort: SearchSort, self: string | null, dense: readonly boolean[]): SearchStatement | null {
  const parsed = parseSearchQuery(text, searchTokenKeys());
  const q = ftsQuery(parsed.words);
  const f = termsSql(parsed.terms, self, q ? SETS : { walk: true, dense });
  if (!q && !f.where.length) return null;
  const terms = f.where.map((w) => ` AND ${w}`).join('');
  const filters = `${terms} AND ${visibleMessageSql('m')}`;
  const select = `SELECT m.id AS messageId, m.channel_id AS channelId, COALESCE(c.name, m.channel_id) AS channelName,
                         m.author_id AS authorId, ${displayNameSql('m.author_id', 'm.channel_id')} AS authorName, u.avatar AS authorAvatar, m.ts, ${rawJsonSql('$.mentions')} AS mentionsJson, m.pruned_at AS prunedAt`;
  const joins = 'LEFT JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.author_id';
  if (!q) {
    return { sql: `${select}, m.content AS snippet FROM messages m ${joins} WHERE 1${filters} ORDER BY m.ts ${TIME_ORDER[sort]} LIMIT ?`, params: [...f.params, limit], hits: toHits };
  }
  // A common word matches much of the archive: rank bare ids first, then read names, mentions and highlights for the shown few.
  const union = searchIndexUnion(q, (fts, hit) => `SELECT m.id, m.ts, '${fts}' AS source, ${hit} AS hit, bm25(${fts}) AS score`, joins, filters, f.params, {
    // linkMetadataAllowedSql already tests a supplying share's visibility.
    sql: terms ? `EXISTS (SELECT 1 FROM messages m ${joins} WHERE m.id = s.id${terms})` : '1', params: f.params,
  });
  const order = (alias: string): string => (sort === 'relevance' ? `${alias}score` : `${alias}ts ${TIME_ORDER[sort]}`);
  // One pass per index marks every shown hit: a match run per row would expand the last word's prefix again each time.
  const marked = SEARCH_INDEXES.map((fts) => `SELECT '${fts}' AS source, rowid AS hit, highlight(${fts}, 0, '${SEARCH_MATCH_START}', '${SEARCH_MATCH_END}') AS snippet
            FROM ${fts} WHERE ${fts} MATCH ? AND +rowid IN (SELECT hit FROM shown WHERE source = '${fts}')`);
  // A message found in several indexes shows its best match (the bare columns beside MIN).
  return {
    sql: `WITH shown AS MATERIALIZED (SELECT id, ts, source, hit, MIN(score) AS score FROM (${union.sql}) GROUP BY id ORDER BY ${order('')} LIMIT ?),
          marked AS MATERIALIZED (${marked.join(' UNION ALL ')})
          ${select}, (SELECT k.snippet FROM marked k WHERE k.source = shown.source AND k.hit = shown.hit) AS snippet, shown.score
          FROM shown CROSS JOIN messages m ON m.id = shown.id ${joins} ORDER BY ${order('shown.')}`,
    params: [...union.params, limit, ...marked.map(() => q)],
    hits: toHits,
  };
}

/** mentionDensityStatement then searchStatement, run on the calling connection. */
export function searchMessages(db: Db, text: string, limit: number, sort: SearchSort, self: string | null = null): SearchHit[] {
  const plan = mentionDensityStatement(text, limit, sort, self);
  const dense = plan ? denseTerms(db.prepare(plan.sql).get(...plan.params) as { dense: string } | undefined) : [];
  const s = searchStatement(text, limit, sort, self, dense);
  return s ? s.hits(db.prepare(s.sql).all(...s.params) as HitRow[]) : [];
}
