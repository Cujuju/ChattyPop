// Contract tests for text retention.
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ARCHIVE_SETTINGS, type ArchiveSettings } from '@shared/settings';
import { MESSAGE_FLAG } from '@shared/components';
import { BYTES_PER_GB, MS_PER_DAY } from '@shared/units';
import { compressRawJson, getSetting, setSetting, type Db } from '../src/core/db';
import { ephemeralMessages } from '../src/core/laterMigrations';
import { DERIVE_VERSION_KEY, rederiveIfStale } from '../src/core/derive/rederive';
import { EVERYONE_TARGET, MENTION_FILL_KEY } from '../src/core/derive/mentions';
import { messagePage } from '../src/core/queries/messages';
import { TextRetentionRunner, applyTextRetention } from '../src/core/textRetention';
import { registerTextCoverage } from '../src/core/textCoverage';
import { applyMigrations, migrationIndex, rawMessage, seedArchive, tempDb, tempDir } from './helpers';
import { ARRIVAL } from '../src/core/arrival';

const CH = '200000000000000001';
const NOW = Date.UTC(2026, 8, 24);
const OLD = NOW - 100 * MS_PER_DAY;
const RECENT = NOW - MS_PER_DAY;

let db: Db;
const settings = (s: Partial<ArchiveSettings>): ArchiveSettings => ({ ...DEFAULT_ARCHIVE_SETTINGS, textTierAfterDays: 90, ...s });
const kinds = () =>
  db.prepare('SELECT content, typeof(raw_json) AS raw, pruned_at IS NOT NULL AS pruned FROM messages ORDER BY ts').all() as {
    content: string;
    raw: string;
    pruned: number;
  }[];

beforeEach(() => {
  db = tempDb();
  const a = seedArchive(db, [{ id: CH }]);
  a.ingestMessages([
    rawMessage(CH, OLD, 'old covered', { embeds: [{ type: 'link', url: 'https://example.com', title: 'Example' }] }),
    rawMessage(CH, OLD + MS_PER_DAY, 'old uncovered'),
    rawMessage(CH, RECENT, 'recent'),
  ], ARRIVAL.gateway);
  // An owner (e.g. a summary) covering only the first message's time; disposed after the test.
  return registerTextCoverage(() => [{ channelIds: [CH], since: OLD - 1, until: OLD + 1 }]);
});

afterEach(() => void vi.restoreAllMocks());

describe('text retention', () => {
  it('full tier changes nothing', async () => {
    expect(await applyTextRetention(db, settings({ textTier: 'full' }), NOW)).toEqual({ compressed: 0, pruned: 0, overCapBytes: 0 });
  });

  it('reads neither messages nor the file when no tier or cap asks for anything', async () => {
    const prepare = vi.spyOn(db, 'prepare');
    await applyTextRetention(db, settings({ textTier: 'full', textCapGb: null }), NOW, true);
    expect(prepare.mock.calls.map(([sql]) => sql).filter((sql) => /dbstat|\bmessages\b/.test(sql))).toEqual([]);
  });

  it('compresses old payloads losslessly: queries still read them', async () => {
    const r = await applyTextRetention(db, settings({ textTier: 'compressed' }), NOW);
    expect(r.compressed).toBe(2);
    expect(kinds()).toEqual([
      { content: 'old covered', raw: 'blob', pruned: 0 },
      { content: 'old uncovered', raw: 'blob', pruned: 0 },
      { content: 'recent', raw: 'text', pruned: 0 },
    ]);
    const page = messagePage(db, { channelId: CH, limit: 10 });
    expect(page[0]!.embeds[0]).toMatchObject({ url: 'https://example.com', title: 'Example' });
  });

  it('summary-only removes text only where an owner covers it', async () => {
    const r = await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW);
    expect(r.pruned).toBe(1);
    expect(kinds().map((k) => k.content)).toEqual(['', 'old uncovered', 'recent']);
    expect(messagePage(db, { channelId: CH, limit: 10 })[0]!.prunedAt).not.toBeNull();
  });

  it('reads pings the first fill has not reached before removing their payload', async () => {
    // As an archive from before the ping tables: the payload names pings, the tables don't, the fill hasn't run.
    db.prepare(`UPDATE messages SET raw_json = json_set(raw_json, '$.mentions', json('[{"id":"u2"}]'), '$.mention_roles', json('["r1"]'),
      '$.mention_everyone', json('true')) WHERE content = 'old covered'`).run();
    db.exec('DELETE FROM message_mentions; DELETE FROM message_group_pings');
    setSetting(db, MENTION_FILL_KEY, 0);
    expect((await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW)).pruned).toBe(1);
    expect(db.prepare('SELECT user_id FROM message_mentions').pluck().all()).toEqual(['u2']);
    expect(db.prepare('SELECT target FROM message_group_pings ORDER BY target').pluck().all()).toEqual([EVERYONE_TARGET, 'r1']);
  });

  describe('over several batches', () => {
    /** Rows a pass handles before it yields. */
    const BATCH = 500;
    const BACKLOG = 2 * BATCH + 1;
    let covered = true;
    beforeEach(() => {
      covered = true;
      seedArchive(db, [{ id: CH }]).ingestMessages(Array.from({ length: BACKLOG }, (_, i) => rawMessage(CH, OLD - MS_PER_DAY + i, `backlog ${i}`)), ARRIVAL.gateway);
      return registerTextCoverage(() => (covered ? [{ channelIds: [CH], since: 0, until: OLD - 1 }] : []));
    });

    it('orders the backlog once, not once per batch', async () => {
      let ordered = 0;
      const prepare = db.prepare.bind(db);
      vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
        const statement = prepare(sql);
        if (!/FROM messages m[^]*ORDER BY/.test(sql)) return statement;
        const all = statement.all.bind(statement);
        return Object.assign(statement, { all: (...params: unknown[]) => { ordered++; return all(...params); } });
      }) as typeof db.prepare);
      expect((await applyTextRetention(db, settings({ textTier: 'compressed' }), NOW)).compressed).toBe(BACKLOG + 2);
      expect(ordered).toBe(2); // the backlog, then what came meanwhile
    });

    it.each(['compressed', 'summary-only'] as const)('over the cap, goes no further than it needs: %s', async (tier) => {
      // Everything is compressed first for the tier that removes text, so only removal can free more.
      if (tier === 'summary-only') await applyTextRetention(db, settings({ textTier: 'compressed', textTierAfterDays: 0 }), NOW);
      const live = db.prepare('SELECT SUM(pgsize - unused) FROM dbstat').pluck().get() as number;
      const r = await applyTextRetention(db, settings({ textTier: tier, textTierAfterDays: 36_500, textCapGb: (live - 1) / BYTES_PER_GB }), NOW);
      expect(tier === 'compressed' ? r.compressed : r.pruned).toBe(BATCH);
    });

    it('compresses what came meanwhile before it removes any text for the cap', async () => {
      await applyTextRetention(db, settings({ textTier: 'compressed', textTierAfterDays: 0 }), NOW);
      const long = (n: number) => rawMessage(CH, OLD - 2 * MS_PER_DAY + n, 'a very long message '.repeat(100));
      const archive = seedArchive(db, [{ id: CH }]);
      archive.ingestMessages([long(0)], ARRIVAL.gateway);
      const live = db.prepare('SELECT SUM(pgsize - unused) FROM dbstat').pluck().get() as number;
      // Compressing the first alone isn't enough; the second arrives while that batch yields.
      setImmediate(() => archive.ingestMessages([long(1)], ARRIVAL.gateway));
      const r = await applyTextRetention(db, settings({ textTier: 'summary-only', textTierAfterDays: 36_500, textCapGb: (live - 2500) / BYTES_PER_GB }), NOW);
      expect(r).toMatchObject({ compressed: 2, pruned: 0 });
    });

    it('stops removing text once its owner drops the coverage', async () => {
      const { pruned } = await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW, false, () => { covered = false; });
      // The batch under way, and the one message another owner still covers.
      expect(pruned).toBe(BATCH + 1);
    });

    it('leaves a message pruned meanwhile alone', async () => {
      const last = db.prepare("UPDATE messages SET content = '', raw_json = NULL, pruned_at = 1 WHERE content = ?");
      const { pruned } = await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW, false, () => void last.run(`backlog ${BACKLOG - 1}`));
      expect(pruned).toBe(BACKLOG);
      expect(db.prepare('SELECT COUNT(*) FROM messages WHERE pruned_at = 1').pluck().get()).toBe(1);
    });
  });

  it('reports what stays over the cap when nothing more may go', async () => {
    const r = await applyTextRetention(db, settings({ textTier: 'full', textCapGb: 1e-9 }), NOW);
    expect(r.compressed).toBe(3);
    expect(r.pruned).toBe(0);
    expect(r.overCapBytes).toBeGreaterThan(0);
  });
});

describe('text retention keeps important messages', () => {
  it('never compresses or removes a message Jev scored notable', async () => {
    const covered = db.prepare("SELECT id FROM messages WHERE content = 'old covered'").pluck().get() as string;
    db.prepare("INSERT INTO jev_judgments (message_id, subject, value, model, judged_at) VALUES (?, 'notable', 0.9, 'fake', 0)").run(covered);
    const r = await applyTextRetention(db, settings({ textTier: 'summary-only', textCapGb: 1e-9 }), NOW, true);
    expect(r.pruned).toBe(0);
    expect(kinds()).toEqual([
      { content: 'old covered', raw: 'text', pruned: 0 },
      { content: 'old uncovered', raw: 'blob', pruned: 0 },
      { content: 'recent', raw: 'blob', pruned: 0 },
    ]);
  });

  it('without the setting, notable scores are ignored', async () => {
    const covered = db.prepare("SELECT id FROM messages WHERE content = 'old covered'").pluck().get() as string;
    db.prepare("INSERT INTO jev_judgments (message_id, subject, value, model, judged_at) VALUES (?, 'notable', 0.9, 'fake', 0)").run(covered);
    expect((await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW)).pruned).toBe(1);
  });
});

describe('summary-only messages after retention', () => {
  const shares = () =>
    db.prepare('SELECT m.content, l.url, l.first_message_id = m.id AS first FROM message_links ml JOIN messages m ON m.id = ml.message_id JOIN links l ON l.id = ml.link_id ORDER BY m.ts, l.url').all();

  it('keep their link shares through a derivation rebuild, which re-derives the rest', async () => {
    seedArchive(db, [{ id: CH }]).ingestMessages([rawMessage(CH, RECENT + 1, 'again https://example.com and https://example.com/b')], ARRIVAL.gateway);
    await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW);
    const before = shares();
    expect(before).toEqual([
      { content: '', url: 'https://example.com', first: 1 },
      { content: 'again https://example.com and https://example.com/b', url: 'https://example.com', first: 0 },
      { content: 'again https://example.com and https://example.com/b', url: 'https://example.com/b', first: 1 },
    ]);
    setSetting(db, DERIVE_VERSION_KEY, 0);
    expect(rederiveIfStale(db, () => undefined)).toBe(3); // the messages with payloads
    expect(shares()).toEqual(before);
  });

  it('are not re-derived by an older build after a newer one stamped the profile', () => {
    const newerBuild = Number.MAX_SAFE_INTEGER;
    setSetting(db, DERIVE_VERSION_KEY, newerBuild);
    expect(rederiveIfStale(db, () => undefined)).toBe(0);
    expect(getSetting(db, DERIVE_VERSION_KEY)).toBe(newerBuild);
  });

  it('stay out of deletion checks when ephemeral: history never lists them', async () => {
    const at = OLD + 2 * MS_PER_DAY;
    const archive = seedArchive(db, [{ id: CH }]);
    const ephemeral = rawMessage(CH, at, 'only you can see this', { flags: MESSAGE_FLAG.ephemeral });
    const normal = rawMessage(CH, at + 1, 'deleted while closed');
    archive.ingestMessages([ephemeral, normal], ARRIVAL.gateway);
    const dispose = registerTextCoverage(() => [{ channelIds: [CH], since: at - 1, until: at + 2 }]);
    await applyTextRetention(db, settings({ textTier: 'summary-only' }), NOW);
    dispose();
    const pruned = db.prepare('SELECT id FROM messages WHERE pruned_at IS NOT NULL').pluck().all();
    expect(pruned).toEqual(expect.arrayContaining([ephemeral.id, normal.id]));
    expect(archive.reconcileDeletes(CH, [], ephemeral.id, normal.id, NOW)).toBe(1);
    expect(db.prepare('SELECT id FROM messages WHERE deleted_at IS NOT NULL').pluck().all()).toEqual([normal.id]);
  });

  it('are marked ephemeral by the migration from their stored payloads, plain or compressed, past damaged ones', () => {
    const old = new Database(join(tempDir(), 'archive.db'));
    applyMigrations(old, 0, migrationIndex(ephemeralMessages));
    const insert = old.prepare("INSERT INTO messages (id, channel_id, author_id, ts, content, raw_json) VALUES (?, ?, 'u1', 0, '', ?)");
    insert.run('1', CH, JSON.stringify({ flags: MESSAGE_FLAG.ephemeral }));
    insert.run('2', CH, compressRawJson(JSON.stringify({ flags: MESSAGE_FLAG.ephemeral | MESSAGE_FLAG.loading })));
    insert.run('3', CH, JSON.stringify({ flags: MESSAGE_FLAG.loading }));
    insert.run('4', CH, null);
    insert.run('5', CH, 'malformed');
    insert.run('6', CH, Buffer.from('broken'));
    applyMigrations(old, migrationIndex(ephemeralMessages));
    expect(old.prepare('SELECT id FROM messages WHERE ephemeral = 1 ORDER BY id').pluck().all()).toEqual(['1', '2']);
  });
});

describe('TextRetentionRunner', () => {
  it('runs one pass at a time and never drops a request made mid-run', async () => {
    let passes = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runner = new TextRetentionRunner(async () => {
      passes++;
      if (passes === 1) await gate;
      return { compressed: 0, pruned: 0, overCapBytes: passes };
    }, () => undefined);
    const first = runner.request();
    await runner.request(); // mid-run: queued, returns at once
    await runner.request(); // coalesces with the queued one
    release();
    await first;
    expect(passes).toBe(2);
    expect(runner.overCapBytes).toBe(2);
  });
});
