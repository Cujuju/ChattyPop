// Archive search conditions and FTS results, including registered plugin tokens.
import { SEARCH_MATCH_END, SEARCH_MATCH_START, type SearchHit } from '@shared/contract';
import { SELF_VALUE, mentionedChannelId, mentionedUserId, parseSearchQuery, type HasKind, type IsKind, type SearchSort, type SearchTerm } from '@shared/searchQuery';
import type { Db } from '../db';
import { EVERYONE_TARGET } from '../derive/mentions';
import { searchTokenKeys, searchTokenCondition } from '../searchTokens';
import { THREAD_KINDS_SQL } from './channelScope';
import { snippet } from './snippet';
import { CONTENT_SQL, rawJsonSql } from './messageContent';
import { mentionsFrom } from './messageExtras';
import { displayNameSql } from './names';
import { visibleMessageSql } from './privacy';
import { searchIndexUnion } from './searchIndexes';

/**
 * About what a result row shows before it clamps (three lines of the search panel): a text this long or shorter shows
 * whole, its line breaks kept; a longer one as a window this long around its first match.
 */
const RESULT_TEXT_CHARS = 160;
const FIRST_MATCH = new RegExp(SEARCH_MATCH_START);
/** Time direction per sort; relevance has no score without words, so a filter-only search lists newest first. */
const TIME_ORDER: Readonly<Record<SearchSort, 'ASC' | 'DESC'>> = { newest: 'DESC', oldest: 'ASC', relevance: 'DESC' };

/** Builds literal quoted FTS5 word phrases requiring all words. Final in-progress words match prefixes; operators and punctuation remain literal. */
export function ftsQuery(text: string): string | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return words.map((w, i) => `"${w.replace(/"/g, '""')}"${i === words.length - 1 ? '*' : ''}`).join(' ');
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

/** SQL: user `alias` has a username, display name or server nickname (anywhere) containing `name`. */
const namedLikeSql = (alias: string, name: string): { sql: string; params: string[] } => {
  const like = `%${name.replace(/^@/, '')}%`;
  return {
    sql: `(${alias}.username LIKE ? OR ${alias}.global_name LIKE ? OR EXISTS (SELECT 1 FROM members mb WHERE mb.user_id = ${alias}.id AND mb.nick LIKE ?))`,
    params: [like, like, like],
  };
};

/*
 * Pings are read from message_mentions and message_group_pings (derive/mentions.ts), which outlive text retention. Messages
 * their first fill hasn't read yet match only once it has.
 */

/** SQL over a ping row's time column `ts`: whether the row is one a mention read keeps. */
type Within = (ts: string) => string;
const ANY_TIME: Within = () => '1';

/**
 * A `mentions:` term two ways, taking the same `params`. `set`: a SELECT of the message ids it matches (rows `within` keeps),
 * read from the ping indexes, so its cost follows their count. `probe`: a test of message `m` by the tables' keys, so a walk in
 * time order pays per message it reads and stops at the search's limit. mentionDensityStatement says which suits a term.
 */
interface MentionForms {
  set: (within: Within) => string;
  probe: string;
  params: (string | number)[];
}

/** SQL: message `m` pings @everyone / @here, or one of the roles user `?` holds in its channel's server, probed by the table's key. */
const PINGS_OWN_GROUP_PROBE = `EXISTS (SELECT 1 FROM message_group_pings gp WHERE gp.message_id = m.id AND (gp.target = '${EVERYONE_TARGET}'
  OR gp.target IN (SELECT orl.value FROM channels pc JOIN members om ON om.guild_id = pc.guild_id AND om.user_id = ?
    JOIN json_each(om.roles) orl WHERE pc.id = m.channel_id)))`;

/**
 * SQL: the messages that ping @everyone / @here, or one of the roles user `?` holds in the message's server. CROSS JOIN fixes
 * the join order (SQLite's documented control): the user's membership in each server by key, their roles, then each role's
 * pings by index, never a scan of every member or ping.
 */
const pingsOwnGroupSet = (within: Within): string => `SELECT gp.message_id FROM message_group_pings gp WHERE gp.target = '${EVERYONE_TARGET}' AND ${within('gp.ts')}
  UNION ALL SELECT gp.message_id FROM guilds og CROSS JOIN members om ON om.guild_id = og.id AND om.user_id = ? CROSS JOIN json_each(om.roles) orl
    CROSS JOIN message_group_pings gp ON gp.target = orl.value AND ${within('gp.ts')}
    CROSS JOIN channels pc ON pc.id = gp.channel_id AND pc.guild_id = om.guild_id`;

/**
 * `mentions:` both ways. `me` follows the shared ping rule (pingsOwner in @shared/pings): the owner mentioned, one of their
 * roles, or @everyone / @here; null (no match) while the owner is unknown. Core has no Suppress settings, so none apply.
 */
function mentionForms(value: string, self: string | null): MentionForms | null {
  if (value.toLowerCase() === SELF_VALUE) {
    if (self === null) return null;
    return {
      set: (within) => `SELECT mm.message_id FROM message_mentions mm WHERE mm.user_id = ? AND ${within('mm.ts')} UNION ALL ${pingsOwnGroupSet(within)}`,
      probe: `(EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = ?) OR ${PINGS_OWN_GROUP_PROBE})`,
      params: [self, self],
    };
  }
  const id = mentionedUserId(value);
  if (id) {
    return {
      set: (within) => `SELECT mm.message_id FROM message_mentions mm WHERE mm.user_id = ? AND ${within('mm.ts')}`,
      probe: 'EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = ?)',
      params: [id],
    };
  }
  const named = namedLikeSql('mu', value);
  return {
    set: (within) => `SELECT mm.message_id FROM message_mentions mm WHERE mm.user_id IN (SELECT mu.id FROM users mu WHERE ${named.sql}) AND ${within('mm.ts')}`,
    probe: `EXISTS (SELECT 1 FROM message_mentions mm JOIN users mu ON mu.id = mm.user_id WHERE mm.message_id = m.id AND ${named.sql})`,
    params: named.params,
  };
}

/** A term whose operand is text, as `mentions:`'s is. */
type MentionTerm = Extract<SearchTerm, { value: string }>;

/** The terms mentionDensityStatement measures, in its answer's order: the query's `mentions:` terms that aren't negated. */
const measuredTerms = (terms: readonly SearchTerm[]): MentionTerm[] => terms.filter((t): t is MentionTerm => t.key === 'mentions' && !t.negated);

/**
 * How a search reads its `mentions:` terms. `walk`: it has no words, so it reads messages in time order and stops at its limit.
 * `dense`: mentionDensityStatement's answer; a term it lacks reads as sparse.
 */
interface MentionReads {
  walk: boolean;
  dense: readonly boolean[];
}
/** Every term as its set: a search with words tests each word hit, and a set's ids are read once for all of them. */
const SETS: MentionReads = { walk: false, dense: [] };

/** `mentions:` as SQL: as a probe of each message, or as its set. */
function mentionsSql(t: MentionTerm, self: string | null, probe: boolean): { sql: string; params: (string | number)[] } {
  const f = mentionForms(t.value, self);
  if (!f) return { sql: '0', params: [] };
  return { sql: probe ? f.probe : `m.id IN (${f.set(ANY_TIME)})`, params: f.params };
}

/** One operator as SQL over `m` (messages), `c` (its channel) and `u` (its author); `self` is the owner's user id. */
function termSql(t: SearchTerm, self: string | null, probe: boolean): { sql: string; params: (string | number)[] } {
  switch (t.key) {
    case 'from': {
      const id = mentionedUserId(t.value);
      if (id) return { sql: 'm.author_id = ?', params: [id] };
      return namedLikeSql('u', t.value);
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
 * Which of a wordless query's measured `mentions:` terms (measuredTerms) are dense, as one row whose `dense` column is a JSON
 * array in their order; null when the query has words (SETS) or no measured term.
 *
 * The search walks messages in `sort`'s time order and stops at `limit` matches. A probe pays per message it reads; a set pays
 * per id. Their per-row costs are close (#412), so for mentions spread evenly they cross at √(limit × messages). A term is dense
 * when `limit` of its messages lie within that many messages of the walk's start: the probe then stops inside them. Else its set
 * is read, which costs its count of ids. Residual: a term mentioned heavily outside that window (a user active only long ago) or
 * a query whose other filters pass few messages costs a read of its whole set, as before #412.
 * The answer reads at most that window of the time index, and `limit` ids per term.
 */
export function mentionDensityStatement(text: string, limit: number, sort: SearchSort, self: string | null): { sql: string; params: (string | number)[] } | null {
  const parsed = parseSearchQuery(text, searchTokenKeys());
  if (ftsQuery(parsed.words)) return null;
  const measured = measuredTerms(parsed.terms);
  if (!measured.length) return null;
  const order = TIME_ORDER[sort];
  const within: Within = (ts) => `${ts} ${order === 'DESC' ? '>=' : '<='} (SELECT ts FROM edge)`;
  const params: (string | number)[] = [limit];
  const dense = measured.map((t) => {
    const f = mentionForms(t.value, self);
    if (!f) return '0';
    params.push(...f.params, limit, limit);
    return `(SELECT count(*) FROM (SELECT DISTINCT message_id FROM (${f.set(within)}) LIMIT ?)) >= ?`;
  });
  // messages.seq only grows, so its largest value bounds the message count. An archive smaller than the window has no edge,
  // so every term reads as its set, which then holds fewer ids than the window.
  return {
    sql: `WITH win(n) AS (SELECT max(1, CAST(ceil(sqrt(? * IFNULL(max(seq), 0))) AS INTEGER)) FROM messages),
            edge(ts) AS (SELECT ts FROM messages ORDER BY ts ${order} LIMIT 1 OFFSET (SELECT n - 1 FROM win))
          SELECT json_array(${dense.join(', ')}) AS dense`,
    params,
  };
}

/** mentionDensityStatement's row as the `dense` list searchStatement takes. */
export const denseTerms = (row: { dense: string } | undefined): boolean[] =>
  row ? (JSON.parse(row.dense) as unknown[]).map((d) => d === 1) : [];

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
  const filters = ` AND ${[...f.where, visibleMessageSql('m')].join(' AND ')}`;
  const select = `SELECT m.id AS messageId, m.channel_id AS channelId, COALESCE(c.name, m.channel_id) AS channelName,
                         m.author_id AS authorId, ${displayNameSql('m.author_id', 'm.channel_id')} AS authorName, u.avatar AS authorAvatar, m.ts, ${rawJsonSql('$.mentions')} AS mentionsJson, m.pruned_at AS prunedAt`;
  const joins = 'LEFT JOIN channels c ON c.id = m.channel_id LEFT JOIN users u ON u.id = m.author_id';
  if (!q) {
    return { sql: `${select}, m.content AS snippet FROM messages m ${joins} WHERE 1${filters} ORDER BY m.ts ${TIME_ORDER[sort]} LIMIT ?`, params: [...f.params, limit], hits: toHits };
  }
  const hits = (fts: string): string => `${select}, highlight(${fts}, 0, '${SEARCH_MATCH_START}', '${SEARCH_MATCH_END}') AS snippet, bm25(${fts}) AS score`;
  // Deduplicates content, derived-text and link-text hits by best match. Applies requested ordering before limiting results.
  const union = searchIndexUnion(q, hits, joins, filters, f.params, {
    sql: `EXISTS (SELECT 1 FROM messages m ${joins} WHERE m.id = s.id${filters})`, params: f.params,
  });
  return {
    sql: `SELECT messageId, channelId, channelName, authorId, authorName, authorAvatar, ts, mentionsJson, prunedAt, snippet, MIN(score) AS score FROM (
            ${union.sql}
          ) GROUP BY messageId ORDER BY ${sort === 'relevance' ? 'score' : `ts ${TIME_ORDER[sort]}`} LIMIT ?`,
    params: [...union.params, limit],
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
