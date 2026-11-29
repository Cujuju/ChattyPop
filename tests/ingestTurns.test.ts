import { expect, it, onTestFinished, vi } from 'vitest';
import { Archive } from '../src/core/archive';
import { ARRIVAL } from '../src/core/arrival';
import { compact, rekey } from '../src/core/db';
import { INGEST_MAX_ROWS, ingestInTurns } from '../src/core/ingestTurns';
import { ArchiveChanges } from '@shared/archiveChanges';
import { rawMessage, seedArchive, tempDb } from './helpers';
import { installRollupStore } from '../src/core/rollups/store';
import { installRollupTriggers } from '../src/core/rollups/triggers';
import { installRollupReferences } from '../src/core/rollups/privacy';
import { writeStatement } from '../src/core/writeStatements';

const CHANNEL = '200000000000000001';
const START = Date.UTC(2026, 0, 1);
const ROWS = INGEST_MAX_ROWS * 3 + 1; // Cross three commit boundaries and leave a short final slice.
const TEMP_STORE_MEMORY = 2;
const page = () => Array.from({ length: ROWS }, (_, n) => rawMessage(CHANNEL, START + n, `message ${n}`, {
  attachments: [{ id: `file-${n}`, filename: 'file.txt', url: 'https://example.test/file' }],
  embeds: [],
}));
const yieldTurn = () => new Promise<void>((done) => setImmediate(done));

function fixture() {
  const db = tempDb(), archive = seedArchive(db, [{ id: CHANNEL }]);
  installRollupStore(db); installRollupTriggers(db); installRollupReferences(db);
  const changes = new ArchiveChanges(); archive.reportChangesWith(changes.add.bind(changes));
  onTestFinished(() => { db.close(); });
  return { db, archive, changes };
}

it.each(['newer', 'older'] as const)('commits only a contiguous %s edge before yielding and resumes after restart', async (direction) => {
  const { db, archive, changes } = fixture();
  const input = page().reverse();
  const pending = archive.ingestSyncPageBatched(CHANNEL, input, direction, true, () => null);
  expect(db.inTransaction).toBe(false);
  const partial = archive.syncState(CHANNEL);
  expect(partial.count).toBe(INGEST_MAX_ROWS);
  expect(partial.backfillComplete).toBe(false);
  expect(partial.oldestId).toBe(input[direction === 'older' ? INGEST_MAX_ROWS - 1 : ROWS - 1]!.id);
  expect(partial.newestId).toBe(input[direction === 'older' ? 0 : ROWS - INGEST_MAX_ROWS]!.id);
  expect(db.prepare('SELECT COUNT(*) FROM attachments').pluck().get()).toBe(INGEST_MAX_ROWS);
  expect(db.prepare('SELECT COUNT(*) FROM rollup_changes').pluck().get()).toBeGreaterThan(0);
  expect(changes.take().inserted?.throughSeq).toBe(INGEST_MAX_ROWS);
  archive.setOptIn(CHANNEL, false);
  expect(await pending).toBeNull();
  const restarted = new Archive(db); restarted.setOptIn(CHANNEL, true);
  expect(await restarted.ingestSyncPageBatched(CHANNEL, input, direction, true, () => null)).toMatchObject({ inserted: ROWS - INGEST_MAX_ROWS });
  expect(restarted.syncState(CHANNEL)).toMatchObject({ count: ROWS, backfillComplete: direction === 'older' });
});

it('rolls back a failing slice, retains prior notifications, and makes retries idempotent', async () => {
  const { db, archive, changes } = fixture();
  const input = page();
  db.exec(`CREATE TRIGGER reject_ingest BEFORE INSERT ON messages WHEN NEW.content = 'message ${INGEST_MAX_ROWS + 1}'
    BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  await expect(archive.ingestMessagesBatched(input, ARRIVAL.import)).rejects.toThrow('fixture failure');
  expect(db.prepare('SELECT COUNT(*) FROM messages').pluck().get()).toBe(INGEST_MAX_ROWS);
  expect(db.prepare('SELECT COUNT(*) FROM attachments').pluck().get()).toBe(INGEST_MAX_ROWS);
  expect(changes.take().inserted?.throughSeq).toBe(INGEST_MAX_ROWS);
  db.exec('DROP TRIGGER reject_ingest');
  expect(await archive.ingestMessagesBatched(input, ARRIVAL.import)).toMatchObject({ inserted: ROWS - INGEST_MAX_ROWS });
  expect(await archive.ingestMessagesBatched(input, ARRIVAL.import)).toEqual({ inserted: 0, edited: 0, skipped: 0 });
});

it.each([null, 'fixture_key'])('keeps memory temp storage and writer triggers across compaction with key %s', (key) => {
  const { db, archive } = fixture();
  if (key !== null) rekey(db, key);
  db.exec(`CREATE TEMP TABLE seen (attachment_id TEXT);
    CREATE TEMP TRIGGER record_attachment AFTER INSERT ON main.attachments
    BEGIN INSERT INTO seen VALUES (NEW.id); END;`);
  expect(db.pragma('temp_store', { simple: true })).toBe(TEMP_STORE_MEMORY);
  archive.ingestMessages(page().slice(0, 1), ARRIVAL.import);
  compact(db);
  expect(db.pragma('temp_store', { simple: true })).toBe(TEMP_STORE_MEMORY);
  archive.ingestMessages(page().slice(1, 2), ARRIVAL.import);
  expect(db.prepare('SELECT attachment_id FROM temp.seen ORDER BY rowid').pluck().all()).toEqual(['file-0', 'file-1']);
});

it('stops a sync page if the account changes during a yield and rejects mismatched channels before writing', async () => {
  const { archive } = fixture(); let owner = 'one';
  const pending = archive.ingestSyncPageBatched(CHANNEL, page(), 'newer', false, () => owner);
  owner = 'two';
  expect(await pending).toBeNull();
  expect(archive.syncState(CHANNEL).count).toBe(INGEST_MAX_ROWS);
  expect(() => archive.ingestSyncPageBatched(CHANNEL, [rawMessage('other', START, 'wrong')], 'newer', false, () => null)).toThrow('another channel');
});

it('never leaves an atomic transaction across a yield and lets another task run between steps', async () => {
  const { db, archive } = fixture();
  expect(() => archive.atomically(() => archive.ingestMessagesBatched(page(), ARRIVAL.import))).toThrow('inside an atomic transaction');
  const pending = archive.ingestMessagesBatched(page(), ARRIVAL.import);
  await yieldTurn();
  expect(db.inTransaction).toBe(false);
  expect(db.prepare('SELECT COUNT(*) FROM messages').pluck().get()).toBeLessThan(ROWS);
  await pending;
});

it('yields even for a single-row call so successive awaited imports cannot starve I/O', async () => {
  const { archive } = fixture();
  let otherTurn = false;
  setImmediate(() => { otherTurn = true; });
  await archive.ingestMessagesBatched(page().slice(0, 1), ARRIVAL.import);
  expect(otherTurn).toBe(true);
});

it('caps cheap slices, shrinks over-budget slices, and recovers to the cap', async () => {
  const expectedSizes = [INGEST_MAX_ROWS, INGEST_MAX_ROWS, INGEST_MAX_ROWS, INGEST_MAX_ROWS / 2, 1, 2, 4, 8, INGEST_MAX_ROWS, INGEST_MAX_ROWS];
  const durationsMs = [0, 10, 100, 10_000, 0, 10, 20, 25, 0, 50];
  const rowCount = expectedSizes.reduce((sum, size) => sum + size, 0);
  const input = Array.from({ length: rowCount }, (_, n) => rawMessage(CHANNEL, START + n, 'message'));
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  onTestFinished(() => { clock.mockRestore(); });

  const sizes: number[] = [];
  const result = await ingestInTurns(input, (batch) => {
    now += durationsMs[sizes.length] ?? 0;
    sizes.push(batch.length);
    return { inserted: batch.length, edited: 0, skipped: 0 };
  });

  expect(sizes).toEqual(expectedSizes);
  expect(result?.inserted).toBe(rowCount);
});

it('reuses writer bytecode across commits and still observes rollback and schema changes', () => {
  const { db } = fixture();
  const prepare = vi.spyOn(db, 'prepare');
  const sql = 'SELECT COUNT(*) FROM users';
  const first = writeStatement(db, sql);
  expect(writeStatement(db, sql)).toBe(first);
  expect(prepare).toHaveBeenCalledTimes(1); prepare.mockRestore();
  db.exec('ALTER TABLE users ADD COLUMN fixture_flag INTEGER');
  expect(first.pluck().get()).toBe(0);
  expect(() => db.transaction(() => {
    db.exec("INSERT INTO users(id, username) VALUES ('probe', 'Probe')");
    expect(first.get()).toBe(1); throw new Error('rollback');
  })()).toThrow('rollback');
  expect(first.get()).toBe(0);
});
