// Contract tests: search's mentions: reads message_mentions, agreeing with the payloads and outliving text retention.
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
const all = (): string[] => db.prepare('SELECT id FROM messages ORDER BY id').pluck().all() as string[];
const complement = (some: readonly string[]): string[] => all().filter((id) => !some.includes(id));

beforeEach(() => {
  db = tempDb();
  const archive = seedArchive(db, [{ id: 'c1', name: 'general' }, { id: 'c2', name: 'trading' }]);
  archive.ingestMessages([
    rawMessage('c1', OLD, 'old ping owner', { mentions: [owner] }),
    rawMessage('c1', OLD + 1, 'old ping bob and carol', { mentions: [bob, carol] }),
    rawMessage('c2', OLD + 2, 'old no ping'),
    rawMessage('c1', RECENT, 'carol speaks', { author: carol, member: { nick: 'Theo' } }),
    rawMessage('c2', RECENT + 1, 'reply pings owner', { mentions: [owner, owner] }),
    rawMessage('c2', RECENT + 2, 'ping carol', { mentions: [carol] }),
    rawMessage('c1', RECENT + 3, 'ping all', { mention_everyone: true }),
    rawMessage('c1', RECENT + 4, 'empty mentions', { mentions: [] }),
  ], ARRIVAL.gateway);
});

describe('mentions: from the mentions table', () => {
  it('finds the messages the payload scan finds, on stored and compressed payloads', async () => {
    expect((await applyTextRetention(db, settings({ textTier: 'compressed' }), NOW)).compressed).toBe(3);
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
    expect(ids('mentions:me')).toEqual([...scanById(OWNER), idOf('ping all')].sort());
  });

  it('finds a stored message once the first fill has read its payload', async () => {
    // As an archive from before message_mentions: payloads name mentions, the table is empty, the fill hasn't run.
    db.exec('DELETE FROM message_mentions');
    setSetting(db, MENTION_FILL_KEY, 0);
    expect(ids(`mentions:<@${OWNER}>`)).toEqual([]);
    await new MentionFillJob(() => db, () => {}).run();
    expect(getSetting(db, MENTION_FILL_KEY)).toBeUndefined();
    expect(ids(`mentions:<@${OWNER}>`)).toEqual(scanById(OWNER));
    expect(ids('mentions:Theo')).toEqual(scanByName('Theo'));
  });

  it('still finds a message whose text retention removed, which the payload scan no longer can', async () => {
    const pingedOwner = idOf('old ping owner');
    const pingedOthers = idOf('old ping bob and carol');
    const dispose = registerTextCoverage(() => [{ channelIds: ['c1'], since: OLD - 1, until: OLD + 2 }]);
    try {
      expect((await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW)).pruned).toBe(2);
    } finally {
      dispose();
    }
    expect(scanById(OWNER)).not.toContain(pingedOwner);

    expect(ids('mentions:me')).toContain(pingedOwner);
    expect(ids('mentions:cuju')).toContain(pingedOwner);
    expect(ids('mentions:Theo')).toContain(pingedOthers);
    expect(ids('-mentions:me')).not.toContain(pingedOwner);
    // The channel's @ badge: a filter-only search; the hit has no text and says when retention removed it.
    const badge = searchMessages(db, mentionsMeInQuery('c1'), 100, 'newest', OWNER);
    expect(badge.map((h) => h.messageId)).toEqual([idOf('ping all'), pingedOwner]);
    expect(badge[1]).toMatchObject({ snippet: '', mentions: {}, prunedAt: expect.any(Number) });
    expect(badge[0]).not.toHaveProperty('prunedAt');
  });
});
