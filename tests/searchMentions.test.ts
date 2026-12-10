// Contract tests: search's mentions: reads the ping tables, agreeing with the payloads and outliving text retention.
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ARCHIVE_SETTINGS, type ArchiveSettings } from '@shared/settings';
import { mentionsMeInQuery } from '@shared/searchQuery';
import { MS_PER_DAY } from '@shared/units';
import { getSetting, setSetting, type Db } from '../src/core/db';
import { MENTION_FILL_KEY, MentionFillJob } from '../src/core/derive/mentions';
import { rawJsonSql } from '../src/core/queries/messageContent';
import { searchMessages } from '../src/core/queries/search';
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
