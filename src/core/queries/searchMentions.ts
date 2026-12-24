// Search's `mentions:` terms as SQL: each as a set of message ids or a per-message probe, and which suits a wordless search.
import { SELF_VALUE, mentionedUserId, type SearchTerm } from '@shared/searchQuery';
import { EVERYONE_TARGET } from '../derive/mentions';
import { likeLiteral, namedUserIdsSql } from './names';

/** SQL: user id `column` is a person with a name (username, display name or nickname) containing `name`, read as one set for the whole search. */
export const namedPersonSql = (column: string, name: string): { sql: string; params: string[] } => {
  const like = `%${likeLiteral(name.replace(/^@/, ''))}%`;
  return { sql: `${column} IN (${namedUserIdsSql('?')})`, params: [like, like, like] };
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
 * pings by index, never a scan of every member or ping. Servers come from channels, as in the probe: a server's guilds row
 * may be missing while its members are known (access.ts).
 */
const pingsOwnGroupSet = (within: Within): string => `SELECT gp.message_id FROM message_group_pings gp WHERE gp.target = '${EVERYONE_TARGET}' AND ${within('gp.ts')}
  UNION ALL SELECT gp.message_id FROM (SELECT DISTINCT guild_id AS id FROM channels WHERE guild_id IS NOT NULL) og
    CROSS JOIN members om ON om.guild_id = og.id AND om.user_id = ? CROSS JOIN json_each(om.roles) orl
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
  const named = namedPersonSql('mm.user_id', value);
  return {
    set: (within) => `SELECT mm.message_id FROM message_mentions mm WHERE ${named.sql} AND ${within('mm.ts')}`,
    // Unary + reads the message's own few mentions; by key, SQLite would look up everyone the name matches, per message.
    probe: `EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND +${named.sql})`,
    params: named.params,
  };
}

/** A term whose operand is text, as `mentions:`'s is. */
export type MentionTerm = Extract<SearchTerm, { value: string }>;

/** The terms mentionDensityStatement measures, in its answer's order: the query's `mentions:` terms that aren't negated. */
export const measuredTerms = (terms: readonly SearchTerm[]): MentionTerm[] => terms.filter((t): t is MentionTerm => t.key === 'mentions' && !t.negated);

/**
 * How a search reads its `mentions:` terms. `walk`: it has no words, so it reads messages in time order and stops at its limit.
 * `dense`: mentionDensityStatement's answer; a term it lacks reads as sparse.
 */
export interface MentionReads {
  walk: boolean;
  dense: readonly boolean[];
}
/** Every term as its set: a search with words tests each word hit, and a set's ids are read once for all of them. */
export const SETS: MentionReads = { walk: false, dense: [] };

/** `mentions:` as SQL: as a probe of each message, or as its set. */
export function mentionsSql(t: MentionTerm, self: string | null, probe: boolean): { sql: string; params: (string | number)[] } {
  const f = mentionForms(t.value, self);
  if (!f) return { sql: '0', params: [] };
  return { sql: probe ? f.probe : `m.id IN (${f.set(ANY_TIME)})`, params: f.params };
}

/**
 * The density answer for `measured` terms of a wordless search walking in time `order`: one row, `dense` a JSON array.
 *
 * The search walks messages in that order and stops at `limit` matches. A probe pays per message it reads; a set pays
 * per id. Their per-row costs are close (#412), so for mentions spread evenly they cross at √(limit × messages). A term is dense
 * when `limit` of its messages lie within that many messages of the walk's start: the probe then stops inside them. Else its set
 * is read, which costs its count of ids. Residual: a term mentioned heavily outside that window (a user active only long ago) or
 * a query whose other filters pass few messages costs a read of its whole set, as before #412.
 * The answer reads at most that window of the time index, and `limit` ids per term.
 */
export function mentionDensitySql(measured: readonly MentionTerm[], limit: number, order: 'ASC' | 'DESC', self: string | null): { sql: string; params: (string | number)[] } {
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

