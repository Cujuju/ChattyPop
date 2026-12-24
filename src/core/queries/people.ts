// People by name, for pickers (a rule's Who, search's from:): display name, username, and server nicknames outside hidden servers.
// Privacy mode leaves out people tied only to hidden places (visiblePersonSql).
import type { PersonMatch } from '@shared/contract';
import type { Db } from '../db';
import { listParam } from './idList';
import { membersWhoSee } from './mentions';
import { LIKE_ESCAPE, likeLiteral, namedUserIdsSql, plainNameSql } from './names';
import { visibleChannelSql, visiblePersonSql } from './privacy';
import { placeSql } from './search';

const COLUMNS = `u.id, ${plainNameSql('u.id')} AS name, u.username, u.avatar`;
const STARTS = `LIKE @prefix ESCAPE '${LIKE_ESCAPE}'`;
const NAMED_IDS = namedUserIdsSql('@like');
/** A name or username starting with the typed name, ranked first. */
const PREFIX_FIRST = `(name ${STARTS} OR u.username ${STARTS}) DESC`;

const likeParams = (name: string) => {
  const escaped = likeLiteral(name);
  return { like: `%${escaped}%`, prefix: `${escaped}%` };
};

/** Names or usernames starting with the query first, then by name: ranked before the limit, so a short query keeps its best matches. */
export function findPeople(db: Db, query: string, limit: number): PersonMatch[] {
  const q = query.trim();
  if (!q) return [];
  return db
    .prepare(`WITH found(id) AS (${NAMED_IDS}) SELECT ${COLUMNS} FROM found JOIN users u ON u.id = found.id WHERE ${visiblePersonSql('u.id', 'SELECT id FROM found')} ORDER BY ${PREFIX_FIRST}, name COLLATE NOCASE LIMIT @limit`)
    .all({ ...likeParams(q), limit }) as PersonMatch[];
}

/**
 * People a `from:` in `query` can find, matching `name` (all when empty), as the composer's `@` reads a channel: those
 * who posted in the archived channels its `in:` and `server:` terms leave (every visible one without them), and the
 * current members who can see one. An archived channel is opted in, or holds messages (a thread of an opted-in one). A name starting with it first, then those in the shown channel's server, then the
 * most messages there.
 */
export function findSearchAuthors(db: Db, name: string, query: string, shownChannelId: string | null, limit: number): PersonMatch[] {
  const q = name.trim();
  const place = placeSql(query);
  const channels = db
    .prepare(`SELECT c.id FROM channels c WHERE ${['(c.opted_in = 1 OR c.id IN (SELECT channel_id FROM channel_authors))', visibleChannelSql('c.id'), ...place.where].join(' AND ')}`)
    .pluck()
    .all(...place.params) as string[];
  const sql = `WITH place(id) AS (SELECT value FROM json_each(@place)),
      shown(guild_id) AS (SELECT guild_id FROM channels WHERE id = @shown),
      posted AS (SELECT ca.author_id AS id, ca.messages, c.guild_id FROM channel_authors ca JOIN channels c ON c.id = ca.channel_id
                 WHERE ca.channel_id IN (SELECT id FROM place)),
      seen AS (SELECT json_extract(value, '$.id') AS id, 0 AS messages, json_extract(value, '$.guildId') AS guild_id FROM json_each(@seen)),
      found AS (SELECT id, SUM(messages) AS messages, MAX(guild_id IN (SELECT guild_id FROM shown)) AS here
                FROM (SELECT * FROM posted UNION ALL SELECT * FROM seen) GROUP BY id)
    SELECT ${COLUMNS} FROM found f JOIN users u ON u.id = f.id
    ${q ? `WHERE f.id IN (${NAMED_IDS})` : ''}
    ORDER BY ${q ? `${PREFIX_FIRST}, ` : ''}f.here DESC, f.messages DESC, name COLLATE NOCASE LIMIT @limit`;
  const params = { place: JSON.stringify(channels), seen: JSON.stringify(membersWhoSee(db, channels)), shown: shownChannelId, limit };
  return db.prepare(sql).all({ ...(q ? likeParams(q) : {}), ...params }) as PersonMatch[];
}

/** The people `ids` name that may show; ids the archive doesn't know are left out. */
export function peopleByIds(db: Db, ids: string[]): PersonMatch[] {
  if (!ids.length) return [];
  return db.prepare(`WITH asked(id) AS (SELECT value FROM json_each(?))
    SELECT ${COLUMNS} FROM users u WHERE u.id IN (SELECT id FROM asked) AND ${visiblePersonSql('u.id', 'SELECT id FROM asked')}`).all(listParam(ids)) as PersonMatch[];
}
