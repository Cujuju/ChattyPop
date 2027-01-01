import { describe, expect, it, vi } from 'vitest';
import { CORE_SYNC_READ_ROWS_MAX } from '../src/core/plugins/syncReadBudget';
import { pluginDb } from '../src/core/plugins/pluginDb';
import { pluginCalls } from '../src/core/plugins/callContext';
import { decorationReads } from '../src/core/plugins/decorationReads';
import { pointLookup } from '../src/core/plugins/syncReadBudget';
import { tempDb } from './helpers';

/** A restored archive window can exceed a single decoration batch, with several notes per message. */
const WINDOW_MESSAGES = 100;
const PARTS_PER_MESSAGE = 4;

describe('live decoration lookup contract', () => {
  it('declares bounded provider reads inside served calls and on host pages; scans remain diagnosed', () => {
    const db = tempDb();
    db.exec('CREATE TABLE decoration_probe (message_id TEXT, part INTEGER, PRIMARY KEY (message_id, part))');
    const ids = Array.from({ length: WINDOW_MESSAGES }, (_, n) => String(n));
    const insert = db.prepare('INSERT INTO decoration_probe VALUES (?, ?)');
    db.transaction(() => { for (const id of ids) for (let part = 0; part < PARTS_PER_MESSAGE; part++) insert.run(id, part); })();
    const storage = pluginDb(() => db, () => true, 'decorator');
    const diag = vi.fn();
    const deps = { diag, strictSyncReads: true };
    const read = (selected: string[]) => new Map(storage.prepare<{ ids: string }, { message_id: string; part: number }>(
      'SELECT message_id, part FROM decoration_probe WHERE message_id IN (SELECT value FROM json_each(@ids))')
      .all({ ids: JSON.stringify(selected) }).map((r) => [`${r.message_id}:${r.part}`, r]));
    const invoke = () => decorationReads('decorator', 'archive.notes', deps, ids, read);
    try {
      expect(invoke().size).toBe(WINDOW_MESSAGES * PARTS_PER_MESSAGE);
      expect(pluginCalls.run({ plugin: 'consumer', member: 'page', reads: true, strict: true,
        signal: new AbortController().signal, priority: 'interactive', diag }, invoke).size).toBe(WINDOW_MESSAGES * PARTS_PER_MESSAGE);
      expect(diag).not.toHaveBeenCalled();
      // One provider call for the page: a call per message kept Core from serving anything else.
      const provider = vi.fn(read);
      decorationReads('decorator', 'archive.notes', deps, ids, provider);
      expect(provider).toHaveBeenCalledOnce();
      // The page may hold a full row budget for every message, and no more.
      db.prepare('DELETE FROM decoration_probe').run();
      db.transaction(() => { for (let part = 0; part <= CORE_SYNC_READ_ROWS_MAX; part++) insert.run('0', part); })();
      expect(() => decorationReads('decorator', 'archive.notes', deps, ['0'], read)).toThrow('plugin-sync-read');
      expect(decorationReads('decorator', 'archive.notes', deps, ['0', '1'], read).size).toBe(CORE_SYNC_READ_ROWS_MAX + 1);
      diag.mockClear();
      expect(() => decorationReads('decorator', 'archive.notes', deps, ids, () => {
        storage.prepare('SELECT COUNT(*) FROM decoration_probe').get();
        return new Map();
      })).toThrow('plugin-sync-read: decorator.archive.notes');
      expect(diag).toHaveBeenCalledWith('plugin-sync-read', { plugin: 'decorator', member: 'archive.notes' });
    } finally { db.close(); }
  });

  it('checks a provider’s statement once, however many messages it prepares it for', () => {
    const db = tempDb();
    db.exec('CREATE TABLE decoration_probe (message_id TEXT PRIMARY KEY, note TEXT)');
    const storage = pluginDb(() => db, () => true, 'decorator');
    const prepare = vi.spyOn(db, 'prepare');
    const ids = Array.from({ length: WINDOW_MESSAGES }, (_, n) => String(n));
    // Not strict: only the checks are counted, so a slow machine passing the time budget must not fail this.
    const deps = { diag: vi.fn(), strictSyncReads: false };
    /** As providers do: one statement per message. */
    const read = (id: string) => storage.prepare('SELECT note FROM decoration_probe WHERE message_id = ?').all(id);
    try {
      for (let page = 0; page < 2; page++) decorationReads('decorator', 'archive.notes', deps, ids, (selected) => new Map(selected.map((id) => [id, read(id)])));
      expect(prepare.mock.calls.filter(([sql]) => sql.startsWith('EXPLAIN'))).toHaveLength(2);
    } finally { db.close(); }
  });

  it('judges a statement again when its plan can change, and refuses a scan every time', () => {
    const db = tempDb();
    try {
      db.exec('CREATE TABLE decoration_probe (name TEXT PRIMARY KEY COLLATE NOCASE, part INTEGER)');
      const byPart = () => pointLookup(db, 'SELECT name FROM decoration_probe WHERE part = ?', [1]);
      expect([byPart(), byPart()]).toEqual([false, false]);
      db.exec('CREATE INDEX probe_part ON decoration_probe(part)');
      expect([byPart(), byPart()]).toEqual([true, true]);
      db.exec('DROP INDEX probe_part');
      expect(byPart()).toBe(false);
      const byName = (pattern: string) => pointLookup(db, 'SELECT name FROM decoration_probe WHERE name LIKE ?', [pattern]);
      expect([byName('abc%'), byName('%abc'), byName('abc%')]).toEqual([true, false, true]);
    } finally { db.close(); }
  });
});
