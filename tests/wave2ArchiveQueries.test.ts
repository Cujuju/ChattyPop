// Wave 2 core contracts: own_reactions migration/maintenance/privacy parity, indexed & async personProfile, and directory parity.
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { describe, expect, it, vi } from 'vitest';
import type { ArchiveEmoji } from '@shared/contract';
import { SETTINGS_KEYS } from '@shared/settings';
import { ARRIVAL } from '../src/core/arrival';
import { compressRawJson, openDb, setSetting, type Db } from '../src/core/db';
import { NOTABLE_SUBJECT } from '../src/core/jev/notable';
import { ownReactionsAndIndexes } from '../src/core/laterMigrations';
import { payloadSql } from '../src/core/queries/messageContent';
import { directory, directoryMatch } from '../src/core/queries/directory';
import { ownEmoji, ownReactions } from '../src/core/queries/ownEmoji';
import { personProfile } from '../src/core/queries/person';
import { personProfileAsync } from '../src/core/queries/hostAsync';
import { visibleMessageSql } from '../src/core/queries/privacy';
import { closeArchiveReads } from '../src/core/reads/archiveReads';
import { applyMigrations, migrationIndex, rawMessage, seedArchive, tempDb, tempDir } from './helpers';
import { hideSome, seedPerfArchive, START_TS, TEST_ARCHIVE } from './perfArchiveFixture';
import { statementPlans } from './queryPlan';

const SELF = 'owner';
const OTHER = 'other';

/** Legacy raw_json scan used as parity oracle for ownReactions(). */
function legacyOwnReactions(db: Db, limit: number): ArchiveEmoji[] {
  const rows = db
    .prepare(
      `SELECT json_extract(r.value, '$.emoji.id') AS emojiId, json_extract(r.value, '$.emoji.name') AS emojiName,
              MAX(json_extract(r.value, '$.emoji.animated')) AS animated, COUNT(*) AS uses, MAX(m.ts) AS last
       FROM (SELECT m.ts, m.raw_json FROM messages m WHERE ${visibleMessageSql('m')} ORDER BY m.ts DESC LIMIT 20000) m,
            json_each(${payloadSql('m')}, '$.reactions') r
       WHERE json_extract(r.value, '$.me') = 1 AND emojiName IS NOT NULL
       GROUP BY COALESCE(emojiId, emojiName) ORDER BY uses DESC, last DESC LIMIT ?`,
    )
    .all(limit) as { emojiId: string | null; emojiName: string; animated: number | null }[];
  return rows.map((r) => ({ id: r.emojiId, name: r.emojiName, animated: r.animated === 1 }));
}

describe('own_reactions migration, maintenance and privacy parity', () => {
  it('seeds own_reactions from plain and zstd payloads while skipping damaged payloads on upgrade', () => {
    const path = join(tempDir(), 'upgrade-own-reactions.db');
    const old = new Database(path);
    const cut = migrationIndex(ownReactionsAndIndexes);
    applyMigrations(old, 0, cut);
    old.exec("INSERT INTO guilds (id, name) VALUES ('100000000000000001', 'G')");
    old.exec("INSERT INTO channels (id, guild_id, name, kind, opted_in) VALUES ('c1', '100000000000000001', 'open', 0, 1)");
    const put = old.prepare('INSERT INTO messages (id, channel_id, author_id, ts, content, raw_json) VALUES (?, ?, ?, ?, ?, ?)');
    put.run('m1', 'c1', OTHER, 100, 'plain', JSON.stringify({
      reactions: [{ emoji: { id: null, name: '🔥', animated: false }, count: 2, me: true }, { emoji: { id: null, name: '👀', animated: false }, count: 1, me: false }],
    }));
    put.run('m2', 'c1', OTHER, 200, 'zstd', compressRawJson(JSON.stringify({
      reactions: [{ emoji: { id: '500000000000000010', name: 'pog', animated: true }, count: 1, me: true }],
    })));
    put.run('m3', 'c1', OTHER, 300, 'damaged-json', '{"reactions": [');
    put.run('m4', 'c1', OTHER, 400, 'damaged-zstd', Buffer.from('not zstd'));
    old.close();

    const db = openDb(path);
    try {
      expect(ownReactions(db, 10)).toEqual(legacyOwnReactions(db, 10));
      expect(ownReactions(db, 10)).toEqual([
        { id: '500000000000000010', name: 'pog', animated: true },
        { id: null, name: '🔥', animated: false },
      ]);
    } finally { db.close(); }
  });

  it('matches legacy ownReactions across live ingest, reaction events, deletes, pruning and privacy mode', () => {
    const db = tempDb();
    try {
      const archive = seedArchive(db, [{ id: 'open' }, { id: 'secret' }]);
      const fire = { id: null, name: '🔥', animated: false };
      const pog = { id: '500000000000000010', name: 'pog', animated: true };
      const star = { id: null, name: '⭐', animated: false };
      const m1 = rawMessage('open', 1_000, 'hello', { reactions: [{ emoji: fire, count: 2, me: true }, { emoji: star, count: 1, me: false }] } as never);
      const m2 = rawMessage('open', 2_000, 'mentions <#secret>', { reactions: [{ emoji: pog, count: 1, me: true }] } as never);
      const m3 = rawMessage('secret', 3_000, 'hidden channel', { reactions: [{ emoji: pog, count: 1, me: true }, { emoji: star, count: 1, me: true }] } as never);
      const m4 = rawMessage('open', 4_000, 'plain');
      archive.ingestMessages([m1, m2, m3, m4], ARRIVAL.sync);

      const checkParity = (): void => {
        for (const priv of [false, true]) {
          setSetting(db, SETTINGS_KEYS.privacyMode, priv);
          expect(ownReactions(db, 24)).toEqual(legacyOwnReactions(db, 24));
        }
        setSetting(db, SETTINGS_KEYS.privacyMode, false);
      };

      archive.setChannelPolicy('secret', { hideInPrivacy: true });
      checkParity();

      // Live ADD (own + burst ignored + other user ignored), REMOVE, REMOVE_EMOJI, REMOVE_ALL.
      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m4.id, emoji: fire, user_id: SELF }, SELF);
      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m4.id, emoji: star, user_id: SELF, burst: true }, SELF);
      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m4.id, emoji: pog, user_id: OTHER }, SELF);
      checkParity();

      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m4.id, emoji: pog, user_id: SELF }, SELF);
      checkParity();

      archive.applyReaction('MESSAGE_REACTION_REMOVE', { channel_id: 'open', message_id: m4.id, emoji: fire, user_id: SELF }, SELF);
      checkParity();

      archive.applyReaction('MESSAGE_REACTION_REMOVE_EMOJI', { channel_id: 'open', message_id: m4.id, emoji: pog }, SELF);
      checkParity();

      archive.applyReaction('MESSAGE_REACTION_REMOVE_ALL', { channel_id: 'secret', message_id: m3.id }, SELF);
      checkParity();

      // Full-payload refresh omitting reactions clears own_reactions for that message.
      const { reactions: _dropped, ...m1Bare } = m1 as unknown as Record<string, unknown>;
      archive.ingestMessages([{ ...(m1Bare as typeof m1), edited_timestamp: new Date(5_000).toISOString() }], ARRIVAL.sync);
      checkParity();

      // Re-add and verify AFTER DELETE and text-retention prune triggers clean up own_reactions.
      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m1.id, emoji: fire, user_id: SELF }, SELF);
      archive.applyReaction('MESSAGE_REACTION_ADD', { channel_id: 'open', message_id: m4.id, emoji: star, user_id: SELF }, SELF);
      checkParity();

      db.prepare("UPDATE messages SET content = '', raw_json = NULL, pruned_at = 999 WHERE id = ?").run(m1.id);
      checkParity();

      db.prepare('DELETE FROM messages WHERE id = ?').run(m4.id);
      checkParity();
    } finally { db.close(); }
  });
});

describe('indexed and async personProfile plus directory parity', () => {
  it('uses author_id indexes, serves personProfile off Core, and matches privacy mode identically', async () => {
    const db = tempDb();
    const fixture = seedPerfArchive(db, TEST_ARCHIVE);
    try {
      const emojiPlan = statementPlans(db, () => ownEmoji(db, 'u0', 22)).join('\n');
      expect(emojiPlan).toContain('SEARCH m USING INDEX messages_author_ts');

      const profilePlan = statementPlans(db, () => personProfile(db, 'u0')).join('\n');
      expect(profilePlan).toContain('SEARCH m USING INDEX messages_author_ts');
      expect(profilePlan).toContain('SEARCH ca USING COVERING INDEX channel_authors_author');
      expect(profilePlan).not.toMatch(/\bSCAN (?:m|messages)\b/);

      for (const privacy of [false, true]) {
        if (privacy) hideSome(db, fixture);
        else setSetting(db, SETTINGS_KEYS.privacyMode, false);
        const expected = personProfile(db, 'u0');
        // Verify channels match direct message aggregation even with channel_authors fast path.
        const directChannels = db.prepare(
          `SELECT m.channel_id AS channelId, COALESCE(c.name, m.channel_id) AS channelName, g.id AS guildId, g.name AS guildName, g.icon AS guildIcon,
                  COUNT(*) AS count, MAX(m.ts) AS lastTs
           FROM messages m LEFT JOIN channels c ON c.id = m.channel_id LEFT JOIN guilds g ON g.id = c.guild_id
           WHERE m.author_id = @user AND ${visibleMessageSql('m')} GROUP BY m.channel_id ORDER BY count DESC, lastTs DESC LIMIT 8`,
        ).all({ user: 'u0' });
        expect(expected?.channels).toEqual(directChannels);

        const coreSql = vi.spyOn(db, 'prepare');
        try {
          expect(await personProfileAsync(db, 'u0')).toEqual(expected);
          expect(await personProfileAsync(db, 'nobody')).toBeNull();
          expect(coreSql).not.toHaveBeenCalled();
        } finally { coreSql.mockRestore(); }
      }
    } finally { await closeArchiveReads(db); db.close(); }
  });

  it('produces identical directory counts with and without privacy mode and notable judgments', () => {
    const db = tempDb();
    const fixture = seedPerfArchive(db, TEST_ARCHIVE);
    try {
      const ids = (db.prepare('SELECT id FROM messages LIMIT 20').pluck().all() as string[]);
      const putNotable = db.prepare('INSERT OR REPLACE INTO jev_judgments (message_id, subject, value, model, judged_at) VALUES (?, ?, ?, ?, ?)');
      ids.forEach((id, i) => putNotable.run(id, NOTABLE_SUBJECT, i % 2 === 0 ? 0.9 : 0.2, 'model', START_TS));

      for (const privacy of [false, true]) {
        if (privacy) hideSome(db, fixture);
        else setSetting(db, SETTINGS_KEYS.privacyMode, false);

        const actual = directory(db, 0, 'u0', 'u0', directoryMatch());
        const channels = actual.flatMap((g) => g.channels);
        for (const c of channels) {
          const directMessages = (db.prepare('SELECT COUNT(*) FROM messages WHERE channel_id = ?').pluck().get(c.id) as number);
          expect(c.messageCount).toBe(directMessages);
        }
        // Notable disabled returns 0 notableCount with identical messageCount and newCount.
        const noNotable = directory(db, 0, 'u0', 'u0', null).flatMap((g) => g.channels);
        expect(noNotable.map((c) => [c.id, c.messageCount, c.newCount])).toEqual(channels.map((c) => [c.id, c.messageCount, c.newCount]));
        expect(noNotable.every((c) => c.notableCount === 0)).toBe(true);
        expect(channels.reduce((n, c) => n + c.notableCount, 0)).toBeGreaterThan(0);
      }
    } finally { db.close(); }
  });
});
