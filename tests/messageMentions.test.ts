// Who each message mentions: derived at ingest and edit, first filled from stored payloads, invalidating rollups, visible by message.
import { describe, expect, it, onTestFinished } from 'vitest';
import Database from 'better-sqlite3-multiple-ciphers';
import type { NoteArchiveChange } from '@shared/archiveChanges';
import { compressRawJson, getSetting, setSetting, type Db } from '../src/core/db';
import { MENTION_FILL_BATCH, MENTION_FILL_KEY, MentionFillJob } from '../src/core/derive/mentions';
import { installRollupStore } from '../src/core/rollups/store';
import { installRollupTriggers } from '../src/core/rollups/triggers';
import { MIGRATIONS } from '../src/core/migrations';
import { applyMigrations, migrationIndex, rawMessage, seedArchive, tempDb } from './helpers';

const START = Date.UTC(2026, 0, 1);
const user = (id: string) => ({ id, username: id });

function fresh(): Db {
  const db = tempDb();
  onTestFinished(() => { db.close(); });
  return db;
}

const rows = (db: Db) => db.prepare('SELECT message_id, user_id, channel_id, author_id, ts FROM message_mentions ORDER BY message_id, user_id').all();
const pairs = (db: Db) => db.prepare('SELECT message_id, user_id FROM message_mentions ORDER BY message_id, user_id').all();

describe('message mentions', () => {
  it('stores each payload mention once, with its message’s channel, author and time, and reports them', () => {
    const db = fresh();
    const archive = seedArchive(db, [{ id: 'c1' }]);
    const kinds: string[][] = [];
    archive.reportChangesWith((_rows, k) => kinds.push([...k]));
    const m = rawMessage('c1', START, 'hi <@u2> <@u3>', { mentions: [user('u2'), user('u3'), user('u2')] });
    archive.ingestMessages([m], 'sync');
    expect(rows(db)).toEqual([
      { message_id: m.id, user_id: 'u2', channel_id: 'c1', author_id: 'u1', ts: START },
      { message_id: m.id, user_id: 'u3', channel_id: 'c1', author_id: 'u1', ts: START },
    ]);
    expect(kinds).toEqual([expect.arrayContaining(['messages', 'mentions'])]);
  });

  it('follows edits: a payload’s list replaces the rows, and an update without one leaves them', () => {
    const db = fresh();
    const archive = seedArchive(db, [{ id: 'c1' }]);
    const m = rawMessage('c1', START, 'hi <@u2> <@u3>', { mentions: [user('u2'), user('u3')] });
    archive.ingestMessages([m], 'sync');
    const kinds: string[][] = [];
    archive.reportChangesWith((_rows, k) => kinds.push([...k]));
    archive.applyUpdate({ id: m.id, channel_id: 'c1', content: 'hi <@u3>', mentions: [user('u3')], edited_timestamp: new Date(START + 1).toISOString() });
    expect(pairs(db)).toEqual([{ message_id: m.id, user_id: 'u3' }]);
    expect(kinds.at(-1)).toContain('mentions');
    archive.applyUpdate({ id: m.id, channel_id: 'c1', pinned: true });
    expect(pairs(db)).toEqual([{ message_id: m.id, user_id: 'u3' }]);
    archive.applyUpdate({ id: m.id, channel_id: 'c1', content: 'hi', mentions: [], edited_timestamp: new Date(START + 2).toISOString() });
    expect(pairs(db)).toEqual([]);
  });

  it('has the fill read an archive that held messages before the table, and leaves a fresh profile without settings', () => {
    const MIGRATION = migrationIndex('CREATE TABLE message_mentions');
    const empty = new Database(':memory:');
    applyMigrations(empty, 0, MIGRATION + 1);
    expect(empty.prepare('SELECT COUNT(*) FROM settings').pluck().get()).toBe(0);
    const used = new Database(':memory:');
    applyMigrations(used, 0, MIGRATION);
    used.exec("INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES ('m', 'c', 'a', 1, '')");
    applyMigrations(used, MIGRATION, MIGRATIONS.length);
    expect(getSetting(used, MENTION_FILL_KEY)).toBe(0);
  });

  it('first fills from stored payloads in batches, agreeing with a scan of the payloads, then stops', async () => {
    const db = fresh();
    setSetting(db, MENTION_FILL_KEY, 0);
    // Stored without derivation, as before the table existed; one more than a batch so the fill takes two steps.
    const insert = db.prepare('INSERT INTO messages (id, channel_id, author_id, ts, content, raw_json) VALUES (?, ?, ?, ?, ?, ?)');
    db.transaction(() => {
      for (let n = 0; n <= MENTION_FILL_BATCH; n++) {
        const mentions = n % 3 === 0 ? [user(`u${n % 7}`), user('u9')] : n % 3 === 1 ? [] : undefined;
        insert.run(`m${n}`, `c${n % 2}`, 'a1', START + n, '', JSON.stringify({ id: `m${n}`, mentions }));
      }
      insert.run('compressed', 'c0', 'a1', START, '', compressRawJson(JSON.stringify({ mentions: [user('u5')] })));
      insert.run('damaged', 'c0', 'a1', START, '', '{"mentions": [');
      insert.run('pruned', 'c0', 'a1', START, '', null);
    })();
    const scan = db.prepare(`SELECT m.id AS message_id, json_extract(j.value, '$.id') AS user_id
      FROM messages m, json_each(m.raw_json, '$.mentions') j WHERE m.id GLOB 'm[0-9]*' GROUP BY m.id, user_id ORDER BY m.id, user_id`).all();
    const notes: Parameters<NoteArchiveChange>[] = [];
    await new MentionFillJob(() => db, (...n) => notes.push(n)).run();
    expect(db.prepare("SELECT message_id, user_id FROM message_mentions WHERE message_id GLOB 'm[0-9]*' ORDER BY message_id, user_id").all()).toEqual(scan);
    expect(db.prepare("SELECT user_id FROM message_mentions WHERE message_id IN ('compressed', 'damaged', 'pruned')").pluck().all()).toEqual(['u5']);
    expect(getSetting(db, MENTION_FILL_KEY)).toBeUndefined();
    expect(notes.every(([, kinds, opts]) => kinds.length === 1 && kinds[0] === 'mentions' && opts?.day === '2026-01-01')).toBe(true);
    expect(notes.flatMap(([r]) => 'messageIds' in r ? [...r.messageIds] : []).sort()).toEqual([...new Set(scan.map((r) => (r as { message_id: string }).message_id)), 'compressed'].sort());
    // Done: a later run reads nothing.
    db.exec('DELETE FROM message_mentions');
    await new MentionFillJob(() => db, () => undefined).run();
    expect(pairs(db)).toEqual([]);
  });

  it('resumes the fill after the last batch it committed', async () => {
    const db = fresh();
    const insert = db.prepare('INSERT INTO messages (seq, id, channel_id, author_id, ts, content, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run(1, 'read', 'c1', 'a1', START, '', JSON.stringify({ mentions: [user('u2')] }));
    insert.run(2, 'unread', 'c1', 'a1', START, '', JSON.stringify({ mentions: [user('u3')] }));
    setSetting(db, MENTION_FILL_KEY, 1);
    await new MentionFillJob(() => db, () => undefined).run();
    expect(pairs(db)).toEqual([{ message_id: 'unread', user_id: 'u3' }]);
  });

  it('marks the mention’s rollup partition, on both sides of a move', () => {
    const db = fresh();
    installRollupStore(db); installRollupTriggers(db);
    db.prepare("INSERT INTO message_mentions VALUES ('m', 'u2', 'c1', 'a1', ?)").run(START);
    expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([{ channel_id: 'c1', day: '2026-01-01', kind: 'mentions' }]);
    db.exec('DELETE FROM rollup_changes; DELETE FROM message_mentions');
    expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([{ channel_id: 'c1', day: '2026-01-01', kind: 'mentions' }]);
  });

  it('shows a mention only while its message is visible', () => {
    const db = fresh();
    db.exec(`
      INSERT INTO guilds (id, name) VALUES ('g', 'G');
      INSERT INTO channels (id, guild_id, name, kind, hide_in_privacy) VALUES ('open', 'g', 'Open', 0, 0), ('hidden', 'g', 'Hidden', 0, 1);
      INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES ('m-open', 'open', 'a1', 1, '<@u2>'), ('m-hidden', 'hidden', 'a1', 2, '<@u2>'),
        ('m-ref', 'open', 'a1', 3, '<@u2> in <#hidden>');
      INSERT INTO message_mentions VALUES ('m-open', 'u2', 'open', 'a1', 1), ('m-hidden', 'u2', 'hidden', 'a1', 2), ('m-ref', 'u2', 'open', 'a1', 3);`);
    const visible = () => db.prepare('SELECT message_id FROM archive_mentions ORDER BY message_id').pluck().all();
    expect(visible()).toEqual(['m-hidden', 'm-open', 'm-ref']);
    setSetting(db, 'privacyMode', true);
    expect(visible()).toEqual(['m-open']);
    expect(db.prepare('SELECT COUNT(*) FROM archive_all_mentions').pluck().get()).toBe(3);
  });
});
