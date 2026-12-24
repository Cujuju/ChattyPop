import { expect, it, onTestFinished } from 'vitest';
import { rawMessage, seedArchive, tempDb } from './helpers';
import { DERIVE_VERSION_KEY, rederiveIfStale } from '../src/core/derive/rederive';
import { installRollupStore } from '../src/core/rollups/store';
import { installRollupTriggers } from '../src/core/rollups/triggers';
import { expandRollupChanges } from '../src/core/rollups/changes';
import { ARRIVAL } from '../src/core/arrival';
import { compressRawJson, setSetting } from '../src/core/db';
import { applyPollVoteEvent } from '../src/core/pollVotes';
import { MS_PER_DAY } from '@shared/units';

const START = Date.UTC(2026, 0, 1);
const ROWS = 200; // Repeated rows in one partition must cost one shared mark, regardless of rollup count.

it('coalesces write marks and expands dependencies after the transaction', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  installRollupStore(db); installRollupTriggers(db);
  db.exec("INSERT INTO rollup_kinds VALUES ('a', 'messages'), ('b', 'messages'), ('c', 'attachments')");
  const insert = db.prepare("INSERT INTO messages(id, channel_id, author_id, ts, content) VALUES (?, 'channel', 'author', ?, '')");
  db.transaction(() => { for (let n = 0; n < ROWS; n++) insert.run(String(n), START + n); })();
  expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([{ channel_id: 'channel', day: '2026-01-01', kind: 'messages' }]);
  expect(db.prepare('SELECT * FROM rollup_dirty').all()).toEqual([]);
  expect(expandRollupChanges(db)).toBe(true);
  expect(db.prepare('SELECT rollup, revision FROM rollup_dirty ORDER BY rollup').all()).toEqual([{ rollup: 'a', revision: 1 }, { rollup: 'b', revision: 1 }]);
  expect(expandRollupChanges(db)).toBe(false);
});

it('preserves both sides of moves and rolls shared marks back with writes', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  installRollupStore(db); installRollupTriggers(db);
  db.exec("INSERT INTO rollup_kinds VALUES ('a', 'messages'), ('a', 'edits'), ('a', 'deletes')");
  db.prepare("INSERT INTO messages(id, channel_id, author_id, ts, content) VALUES ('m', 'old', 'author', ?, '')").run(START);
  while (expandRollupChanges(db)) { /* Consume the original arrival. */ }
  db.exec('DELETE FROM rollup_dirty');
  expect(() => db.transaction(() => {
    db.exec("UPDATE messages SET channel_id = 'rolled-back' WHERE id = 'm'");
    throw new Error('rollback');
  })()).toThrow('rollback');
  expect(expandRollupChanges(db)).toBe(false);
  db.prepare("UPDATE messages SET channel_id = 'new', ts = ts + ? WHERE id = 'm'").run(MS_PER_DAY);
  while (expandRollupChanges(db)) { /* Expand the committed move. */ }
  expect(db.prepare('SELECT channel_id, day FROM rollup_dirty ORDER BY channel_id').all()).toEqual([
    { channel_id: 'new', day: '2026-01-02' }, { channel_id: 'old', day: '2026-01-01' },
  ]);
});

it('coalesces marks inside outer upserts without inheriting their conflict policy', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  installRollupStore(db); installRollupTriggers(db);
  const upsert = db.prepare(`INSERT INTO links(url, platform, first_message_id, first_channel_id, first_author_id, first_ts)
    VALUES ('https://example.test', 'web', 'message', 'channel', 'author', ?)
    ON CONFLICT(url) DO UPDATE SET first_ts = excluded.first_ts`);
  db.transaction(() => { upsert.run(START + 1); upsert.run(START); })();
  expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([{ channel_id: 'channel', day: '2026-01-01', kind: 'links' }]);
});

it('waits for a nullable attachment timestamp before recording its partition', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  installRollupStore(db); installRollupTriggers(db);
  db.exec("INSERT INTO attachments(id, message_id, channel_id, filename, url) VALUES ('file', 'message', 'channel', 'file', 'https://example.test')");
  expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([]);
  db.prepare("UPDATE attachments SET ts = ? WHERE id = 'file'").run(START);
  expect(db.prepare('SELECT * FROM rollup_changes').all()).toEqual([{ channel_id: 'channel', day: '2026-01-01', kind: 'attachments' }]);
});

it('leaves a day settled when only reactions, poll votes or storage change', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  installRollupStore(db); installRollupTriggers(db);
  const archive = seedArchive(db, [{ id: 'channel' }]);
  const poll = { question: { text: 'Which?' }, answers: [{ answer_id: 1, poll_media: { text: 'This' } }] };
  const message = rawMessage('channel', START, 'text', { poll } as never);
  archive.ingestMessages([message], ARRIVAL.gateway);
  const marks = () => db.prepare('SELECT DISTINCT kind FROM rollup_changes ORDER BY kind').pluck().all();
  const payload = () => db.prepare('SELECT raw_json FROM messages').pluck().get() as string;
  const store = db.prepare('UPDATE messages SET raw_json = ?');
  const target = { channel_id: 'channel', message_id: message.id, user_id: 'other' };
  db.exec('DELETE FROM rollup_changes');

  expect(archive.applyReaction('MESSAGE_REACTION_ADD', { ...target, emoji: { id: null, name: '👍' } }, 'me')).toBe(true);
  expect(applyPollVoteEvent(db, 'MESSAGE_POLL_VOTE_ADD', { ...target, answer_id: 1 }, 'me')).toBe(true);
  const text = payload();
  store.run(compressRawJson(text));
  expect(marks()).toEqual([]);

  // Payload changes that are edits still count, damaged payloads included.
  store.run(text); db.exec('DELETE FROM rollup_changes');
  store.run(JSON.stringify({ ...JSON.parse(text), embeds: [{ title: 'Preview' }] }));
  expect(marks()).toEqual(['deletes', 'edits']);
  db.exec('DELETE FROM rollup_changes'); store.run('{damaged');
  expect(marks()).toEqual(['deletes', 'edits']);
});

it('marks every day a link was shared on when new link rules change its address, not only its first', () => {
  const db = tempDb(); onTestFinished(() => { db.close(); });
  const archive = seedArchive(db, [{ id: 'channel' }]);
  installRollupStore(db); installRollupTriggers(db);
  const share = (day: number, url: string) => rawMessage('channel', START + day * MS_PER_DAY, url);
  archive.ingestMessages([share(0, 'https://a.test/x'), share(1, 'https://a.test/x'), share(2, 'https://b.test/y'), share(3, 'https://b.test/y')], ARRIVAL.sync);
  // As older rules filed it.
  db.exec("UPDATE links SET url = 'https://a.test/old' WHERE url = 'https://a.test/x'; DELETE FROM rollup_changes");
  setSetting(db, DERIVE_VERSION_KEY, 0);
  rederiveIfStale(db, () => undefined);
  const days = db.prepare("SELECT day FROM rollup_changes WHERE kind = 'links' ORDER BY day").pluck().all();
  // The unchanged link's first day is marked by its rebuilt row; its later share is as it was.
  expect(days).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
});
