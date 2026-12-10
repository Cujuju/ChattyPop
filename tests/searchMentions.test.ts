// Contract tests: search's mentions: reads the ping tables, agreeing with the payloads and outliving text retention.
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ARCHIVE_SETTINGS, type ArchiveSettings } from '@shared/settings';
import { mentionsMeInQuery, type SearchSort } from '@shared/searchQuery';
import { MS_PER_DAY } from '@shared/units';
import { getSetting, setSetting, type Db } from '../src/core/db';
import { MENTION_FILL_KEY, MentionFillJob } from '../src/core/derive/mentions';
import { rawJsonSql } from '../src/core/queries/messageContent';
import { denseTerms, mentionDensityStatement, searchMessages, searchStatement } from '../src/core/queries/search';
import { registerTextCoverage } from '../src/core/textCoverage';
import { applyTextRetention } from '../src/core/textRetention';
import { ARRIVAL } from '../src/core/arrival';
import { rawMessage, seedArchive, tempDb } from './helpers';

const NOW = Date.UTC(2026, 8, 24);
/** Past the retention age below, so retention may compress or remove these. */
const OLD = NOW - 100 * MS_PER_DAY;
const RECENT = NOW - MS_PER_DAY;
const RETENTION_AGE_DAYS = 90;
const OWNER = 'u9';
const OWNER_ROLE = 'r1';

const owner = { id: OWNER, username: 'cujuju', global_name: 'Cujuju' };
const bob = { id: 'u2', username: 'bob', global_name: null };
const carol = { id: 'u3', username: 'carol', global_name: 'Caz' };

let db: Db;
const settings = (s: Partial<ArchiveSettings>): ArchiveSettings => ({ ...DEFAULT_ARCHIVE_SETTINGS, textTierAfterDays: RETENTION_AGE_DAYS, ...s });
const ids = (q: string, self: string | null = OWNER): string[] => searchMessages(db, q, 100, 'newest', self).map((h) => h.messageId).sort();
const idOf = (content: string): string => db.prepare('SELECT id FROM messages WHERE content = ?').pluck().get(content) as string;

/** The payload scan `mentions:` used before the table: users named in each payload's `$.mentions`, matching `where` over `mu`. */
const payloadScan = (where: string, ...params: string[]): string[] =>
  db.prepare(`SELECT DISTINCT m.id FROM messages m, json_each(${rawJsonSql('$.mentions')}) j JOIN users mu ON mu.id = json_extract(j.value, '$.id')
    WHERE ${where} ORDER BY m.id`).pluck().all(...params) as string[];
const scanById = (id: string): string[] => payloadScan('mu.id = ?', id);
const scanByName = (name: string): string[] => {
  const like = `%${name}%`;
  return payloadScan('(mu.username LIKE ? OR mu.global_name LIKE ? OR EXISTS (SELECT 1 FROM members mb WHERE mb.user_id = mu.id AND mb.nick LIKE ?))', like, like, like);
};
/** The payload scan `mentions:me` used before the ping tables: the owner named, one of their roles in its server, or @everyone. */
const scanMe = (): string[] => db.prepare(`SELECT m.id FROM messages m WHERE
    EXISTS (SELECT 1 FROM json_each(${rawJsonSql('$.mentions')}) j WHERE json_extract(j.value, '$.id') = @owner)
    OR EXISTS (SELECT 1 FROM json_each(${rawJsonSql('$.mention_roles')}) pr JOIN channels pc ON pc.id = m.channel_id
      JOIN members om ON om.guild_id = pc.guild_id AND om.user_id = @owner JOIN json_each(om.roles) orl ON orl.value = pr.value)
    OR ${rawJsonSql('$.mention_everyone')} = 1
  ORDER BY m.id`).pluck().all({ owner: OWNER }) as string[];
const all = (): string[] => db.prepare('SELECT id FROM messages ORDER BY id').pluck().all() as string[];
const complement = (some: readonly string[]): string[] => all().filter((id) => !some.includes(id));

beforeEach(() => {
  db = tempDb();
  const archive = seedArchive(db, [{ id: 'c1', name: 'general' }, { id: 'c2', name: 'trading' }, { id: 'c3', name: 'elsewhere', guildId: 'g2' }],
    { guilds: [{ id: 'g1', name: 'G' }, { id: 'g2', name: 'Other' }] });
  db.prepare('INSERT INTO members (guild_id, user_id, roles, updated_at) VALUES (?, ?, ?, 0)').run('g1', OWNER, JSON.stringify([OWNER_ROLE]));
  archive.ingestMessages([
    rawMessage('c1', OLD, 'old ping owner', { mentions: [owner] }),
    rawMessage('c1', OLD + 1, 'old ping bob and carol', { mentions: [bob, carol] }),
    rawMessage('c2', OLD + 2, 'old no ping'),
    rawMessage('c1', OLD + 3, 'old ping owner role', { mention_roles: [OWNER_ROLE] }),
    rawMessage('c1', OLD + 4, 'old ping everyone', { mention_everyone: true }),
    rawMessage('c1', RECENT, 'carol speaks', { author: carol, member: { nick: 'Theo' } }),
    rawMessage('c2', RECENT + 1, 'reply pings owner', { mentions: [owner, owner] }),
    rawMessage('c2', RECENT + 2, 'ping carol', { mentions: [carol] }),
    rawMessage('c1', RECENT + 3, 'ping all', { mention_everyone: true }),
    rawMessage('c1', RECENT + 4, 'empty mentions', { mentions: [], mention_roles: [], mention_everyone: false }),
    rawMessage('c2', RECENT + 5, 'ping another role', { mention_roles: ['r2'] }),
    // The owner holds no roles in this server.
    rawMessage('c3', RECENT + 6, 'ping owner role elsewhere', { mention_roles: [OWNER_ROLE] }),
  ], ARRIVAL.gateway);
});

/** The search's matches with its measured terms read as `dense` says, skipping the density answer. */
const idsAs = (q: string, dense: readonly boolean[]): string[] => {
  const s = searchStatement(q, 100, 'newest', OWNER, dense)!;
  return s.hits(db.prepare(s.sql).all(...s.params) as Parameters<typeof s.hits>[0]).map((h) => h.messageId).sort();
};
const density = (q: string, limit: number, sort: SearchSort = 'newest', self: string | null = OWNER): boolean[] => {
  const plan = mentionDensityStatement(q, limit, sort, self)!;
  return denseTerms(db.prepare(plan.sql).get(...plan.params) as { dense: string });
};
const plan = (q: string, dense: boolean): string => {
  const s = searchStatement(q, 50, 'newest', OWNER, [dense])!;
  return (db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...s.params) as { detail: string }[]).map((r) => r.detail).join('\n');
};

describe('mentions: as a set or a probe', () => {
  const QUERIES = [`mentions:<@${OWNER}>`, 'mentions:cuju', 'mentions:Theo', 'mentions:me', 'mentions:me in:general', 'mentions:me mentions:cuju',
    'mentions:me -mentions:cuju'];

  it('finds the same messages either way, each term read on its own', () => {
    for (const q of QUERIES) {
      const expected = ids(q);
      for (const dense of [[true, true], [false, false], [true, false], [false, true]]) expect(idsAs(q, dense), `${q} ${dense}`).toEqual(expected);
    }
    expect(idsAs('mentions:me', [true])).toEqual(scanMe());
  });

  it('matches a ping of the owner’s role in a server with no guilds row, either way', () => {
    db.exec(`INSERT INTO channels (id, guild_id, name, kind) VALUES ('c4', 'g3', 'unnamed', 0);
      INSERT INTO members (guild_id, user_id, roles, updated_at) VALUES ('g3', '${OWNER}', '["r3"]', 0);
      INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES ('m-g3', 'c4', 'u1', ${RECENT + 7}, 'ping role in an unnamed server');
      INSERT INTO message_group_pings (message_id, target, channel_id, ts) VALUES ('m-g3', 'r3', 'c4', ${RECENT + 7});`);
    expect(db.prepare("SELECT COUNT(*) FROM guilds WHERE id = 'g3'").pluck().get()).toBe(0);
    for (const q of ['mentions:me', 'ping mentions:me']) {
      for (const dense of [true, false]) expect(idsAs(q, [dense]), `${q} ${dense}`).toContain('m-g3');
    }
  });

  it('reads every term as its set when the search has words, which tests each word hit', () => {
    const s = (dense: boolean) => searchStatement('ping mentions:me -mentions:cuju', 50, 'newest', OWNER, [dense])!.sql;
    expect(s(true)).toBe(s(false));
    expect(s(true)).not.toMatch(/mm\.message_id = m\.id/);
    expect(mentionDensityStatement('ping mentions:me', 50, 'newest', OWNER)).toBeNull();
  });

  it('reads a term as dense when `limit` of its messages lie within the √(limit × messages) the walk reads first', () => {
    const messages = db.prepare('SELECT max(seq) FROM messages').pluck().get() as number;
    const sets = [scanMe(), scanById('u2')];
    const seen = new Set<string>();
    for (const sort of ['newest', 'oldest'] as const) {
      const walk = db.prepare(`SELECT id FROM messages ORDER BY ts ${sort === 'newest' ? 'DESC' : 'ASC'}`).pluck().all() as string[];
      for (let limit = 1; limit <= messages; limit++) {
        const window = Math.ceil(Math.sqrt(limit * messages));
        const first = window <= walk.length ? walk.slice(0, window) : [];
        const expected = sets.map((set) => set.filter((id) => first.includes(id)).length >= limit);
        seen.add(JSON.stringify(expected));
        expect(density('mentions:me -mentions:<@u3> mentions:<@u2>', limit, sort), `${sort} ${limit}`).toEqual(expected);
      }
    }
    // Both answers for each term occur above, and the owner's pings sit at both ends of the archive.
    expect([...seen].sort()).toEqual(expect.arrayContaining(['[false,false]', '[true,false]', '[true,true]']));
    expect(density('mentions:me', 1, 'newest', null)).toEqual([false]);
    expect(mentionDensityStatement('-mentions:me in:general', 50, 'newest', OWNER)).toBeNull();
  });

  it('walks messages newest first when dense, and reads the user index when sparse', () => {
    db.exec('ANALYZE');
    expect(plan(`mentions:<@${OWNER}>`, true)).toMatch(/SCAN m USING INDEX messages_ts/);
    expect(plan(`mentions:<@${OWNER}>`, false)).toMatch(/SEARCH mm USING COVERING INDEX message_mentions_user/);
    expect(plan('mentions:me', false)).toMatch(/message_group_pings_target/);
  });
});

describe('mentions: from the ping tables', () => {
  it('finds the messages the payload scan finds, on stored and compressed payloads', async () => {
    expect((await applyTextRetention(db, settings({ textTier: 'compressed' }), NOW)).compressed).toBe(5);
    for (const id of [OWNER, 'u2', 'u3', 'nobody']) {
      expect(ids(`mentions:<@${id}>`)).toEqual(scanById(id));
      expect(ids(`-mentions:<@${id}>`)).toEqual(complement(scanById(id)));
    }
    for (const name of ['cuju', 'bob', 'Caz', 'Theo', 'zed']) {
      expect(ids(`mentions:${name}`)).toEqual(scanByName(name));
      expect(ids(`-mentions:${name}`)).toEqual(complement(scanByName(name)));
    }
    expect(scanById(OWNER)).toHaveLength(2);
    expect(scanByName('Theo')).toEqual([idOf('old ping bob and carol'), idOf('ping carol')].sort());
    expect(scanMe()).toEqual([...scanById(OWNER), idOf('old ping owner role'), idOf('old ping everyone'), idOf('ping all')].sort());
    expect(ids('mentions:me')).toEqual(scanMe());
    expect(ids('-mentions:me')).toEqual(complement(scanMe()));
    expect(ids('mentions:me')).not.toContain(idOf('ping owner role elsewhere'));
  });

  it('finds a stored message once the first fill has read its payload', async () => {
    // As an archive from before the ping tables: payloads name pings, the tables are empty, the fill hasn't run.
    db.exec('DELETE FROM message_mentions; DELETE FROM message_group_pings');
    setSetting(db, MENTION_FILL_KEY, 0);
    expect(ids(`mentions:<@${OWNER}>`)).toEqual([]);
    expect(ids('mentions:me')).toEqual([]);
    await new MentionFillJob(() => db, () => {}).run();
    expect(getSetting(db, MENTION_FILL_KEY)).toBeUndefined();
    expect(ids(`mentions:<@${OWNER}>`)).toEqual(scanById(OWNER));
    expect(ids('mentions:Theo')).toEqual(scanByName('Theo'));
    expect(ids('mentions:me')).toEqual(scanMe());
  });

  it('still finds a message whose text retention removed, which the payload scan no longer can', async () => {
    const pingedOwner = idOf('old ping owner');
    const pingedOthers = idOf('old ping bob and carol');
    const pingedRole = idOf('old ping owner role');
    const pingedEveryone = idOf('old ping everyone');
    const dispose = registerTextCoverage(() => [{ channelIds: ['c1'], since: OLD - 1, until: OLD + 5 }]);
    try {
      expect((await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW)).pruned).toBe(4);
    } finally {
      dispose();
    }
    expect(scanById(OWNER)).not.toContain(pingedOwner);
    expect(scanMe()).not.toContain(pingedRole);
    expect(scanMe()).not.toContain(pingedEveryone);

    expect(ids('mentions:me')).toEqual(expect.arrayContaining([pingedOwner, pingedRole, pingedEveryone]));
    expect(ids('mentions:cuju')).toContain(pingedOwner);
    expect(ids('mentions:Theo')).toContain(pingedOthers);
    for (const pinged of [pingedOwner, pingedRole, pingedEveryone]) expect(ids('-mentions:me')).not.toContain(pinged);
    // The channel's @ badge: a filter-only search; the hit has no text and says when retention removed it.
    const badge = searchMessages(db, mentionsMeInQuery('c1'), 100, 'newest', OWNER);
    expect(badge.map((h) => h.messageId)).toEqual([idOf('ping all'), pingedEveryone, pingedRole, pingedOwner]);
    expect(badge[3]).toMatchObject({ snippet: '', mentions: {}, prunedAt: expect.any(Number) });
    expect(badge[0]).not.toHaveProperty('prunedAt');
  });
});
