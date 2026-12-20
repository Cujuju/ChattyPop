import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3-multiple-ciphers';
import { rawJsonText } from '../rawJson';
import { checkReadStatement, type ReadConnection, type ReadQuery, type ReadReply, type ReadWorkerMessage } from './protocol';
import { foldRollup } from './rollupFold';
import { directory } from '../queries/directory';
import { unjudged } from '../conversations/unjudged';
import { messageSnapshotByIds, messagePageSnapshot, messageWindowSnapshot } from '../queries/messages';
import { ownEmoji, ownReactions } from '../queries/ownEmoji';
import { personProfile } from '../queries/person';
import { statusMetadata } from '../archiveStatus';
import { linkPreviews } from '../queries/linkPreviews';
import { archivePayloads } from '../plugins/archivePayloads';
import { messageParts } from '../messageParts';
import { partTexts } from '../derivedText';
import { ownCommands } from '../queries/ownCommands';
import { savedWritableChannels } from '../queries/savedWritableChannels';
import { syncState } from '../queries/syncState';
import { catchUpPage } from '../rules/catchUpRead';

/** Page cache per warm read worker (16 MiB, negative PRAGMA cache_size is KiB). */
const READ_WORKER_CACHE_KIB = 16_000;
/** Wait out transient writer/checkpoint locks explicitly, independent of driver defaults. */
const READ_WORKER_BUSY_TIMEOUT_MS = 5_000;
/** Release file handles and WAL reader state once a worker sits idle. */
export const READ_WORKER_IDLE_CLOSE_MS = 30_000;
/** Cap cached ad-hoc/plugin prepared statements so dynamic SQL cannot grow memory without bound. */
const MAX_CACHED_STATEMENTS = 128;
/** SQLite primary error code prefixes indicating the persistent handle should be reopened (covers extended codes like SQLITE_IOERR_SHMMAP). */
const CONNECTION_ERROR_PREFIXES = ['SQLITE_NOTADB', 'SQLITE_CORRUPT', 'SQLITE_IOERR', 'SQLITE_CANTOPEN', 'SQLITE_READONLY_DBMOVED'] as const;

const isConnectionError = (code: string | undefined): boolean =>
  code !== undefined && CONNECTION_ERROR_PREFIXES.some((prefix) => code === prefix || code.startsWith(`${prefix}_`));

const { path, key, idleCloseMs = READ_WORKER_IDLE_CLOSE_MS } = workerData as ReadConnection;
let db: Database.Database | undefined;
const statements = new Map<string, Database.Statement>();
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function closeDb(): void {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  statements.clear();
  if (db) {
    try { db.close(); } catch { /* closing an already-broken handle */ }
    db = undefined;
  }
}

function scheduleIdleClose(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(closeDb, idleCloseMs);
  idleTimer.unref();
}

function ensureDb(): Database.Database {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (db?.open) return db;
  statements.clear();
  const conn = new Database(path, { readonly: true, fileMustExist: true });
  try {
    if (key !== null) {
      if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error('Archive key has an unexpected format.');
      conn.pragma(`key = '${key}'`);
    }
    conn.pragma(`busy_timeout = ${READ_WORKER_BUSY_TIMEOUT_MS}`);
    conn.pragma(`cache_size = -${READ_WORKER_CACHE_KIB}`);
    conn.function('msg_json', { deterministic: true }, (v: unknown) => rawJsonText(v as string | Buffer | null));
    // Persistent views and plugin tables are shared; the host installs no authorizer or attached databases.
    conn.pragma('query_only = ON');
    db = conn;
    return conn;
  } catch (error) {
    try { conn.close(); } catch { /* ignore close error on failed open */ }
    throw error;
  }
}

function prepareRead(conn: Database.Database, source: string): Database.Statement {
  let stmt = statements.get(source);
  if (stmt) return stmt;
  stmt = conn.prepare(source);
  if (!stmt.readonly || !stmt.reader) throw new Error('Archive reads require a read-only row statement');
  if (statements.size >= MAX_CACHED_STATEMENTS) {
    const oldest = statements.keys().next().value;
    if (oldest !== undefined) statements.delete(oldest);
  }
  statements.set(source, stmt);
  return stmt;
}

parentPort!.on('message', async (message: ReadWorkerMessage) => {
  if ('kind' in message) {
    closeDb();
    parentPort!.postMessage({ kind: 'closed' } satisfies ReadReply);
    parentPort!.close();
    return;
  }
  const { sql, params, compute, host } = message;
  let reply: ReadReply;
  try {
    checkReadStatement(sql);
    const conn = ensureDb();
    parentPort!.postMessage({ kind: 'started' } satisfies ReadReply);
    const read = async (source: string, values: ReadQuery['params'] = []): Promise<unknown[]> => {
      checkReadStatement(source);
      const stmt = prepareRead(conn, source);
      return Array.isArray(values) ? stmt.all(...values) : stmt.all(values);
    };
    let rows: unknown[];
    if (host) {
      conn.exec('BEGIN');
      switch (host.kind) {
        case 'directory': rows = directory(conn, host.unseen, host.self, host.reader, host.notable); break;
        case 'unjudged': rows = unjudged(conn, host.now, host.limit); break;
        case 'ownReactions': rows = ownReactions(conn, host.limit); break;
        case 'personProfile': {
          const profile = personProfile(conn, host.userId);
          rows = profile ? [profile] : [];
          break;
        }
        case 'status': rows = [statusMetadata(conn)]; break;
        case 'linkPreviews': rows = [...linkPreviews(conn, host.ids, host.scope)]; break;
        case 'ownEmoji': rows = ownEmoji(conn, host.authorId, host.limit); break;
        case 'ownCommands': rows = ownCommands(conn, host.userId, host.limit); break;
        case 'savedWritableChannels': rows = savedWritableChannels(conn, host.accountId); break;
        case 'syncState': rows = [syncState(conn, host.channelId)]; break;
        case 'ruleCatchUp': rows = [catchUpPage(conn, host.since, host.cursor)]; break;
        case 'messagePage': rows = [messagePageSnapshot(conn, host.query)]; break;
        case 'messageWindow': {
          const window = messageWindowSnapshot(conn, host.query);
          const d = host.directory;
          const guild = d && typeof host.query.channelId === 'string' && directory(conn, d.unseen, d.self, d.reader, d.notable, host.query.channelId).find((g) => g.channels.length);
          const channel = guild && guild.channels[0];
          rows = [guild && channel ? { ...window, channel: { ...channel, guildName: guild.name } } : window];
          break;
        }
        case 'messages': rows = [messageSnapshotByIds(conn, host.ids)]; break;
        case 'payloads': rows = [...archivePayloads(conn, host.ids)]; break;
        case 'parts': rows = [{ parts: [...messageParts(conn, host.ids)], texts: partTexts(conn, host.ids) }]; break;
      }
      conn.exec('COMMIT');
    } else if (compute) {
      conn.exec('BEGIN');
      const { seq } = prepareRead(conn, 'SELECT COALESCE(MAX(seq), 0) AS seq FROM messages').get() as { seq: number };
      // Functions are closure-free; explicit data carries table names and configuration across the worker boundary.
      const fn = new Function(`"use strict"; return (${compute.source});`)() as (...args: unknown[]) => Promise<unknown[]>;
      const result = await fn(compute.partition, read, new AbortController().signal, compute.data);
      if (!Array.isArray(result)) throw new Error('Rollup compute must return row arrays');
      const fold = compute.fold ? foldRollup(conn, compute.fold, compute.partition as { channelId: string; day: string }, result as Record<string, unknown>[]) : undefined;
      rows = [{ rows: result, watermark: seq, fold }];
      conn.exec('COMMIT');
    } else rows = await read(sql, params);
    reply = { kind: 'rows', rows };
  } catch (error) {
    const e = error as Error & { code?: string };
    if (isConnectionError(e.code)) closeDb();
    reply = { kind: 'error', message: e.message, code: e.code };
  } finally {
    if (db?.open && db.inTransaction) {
      try { db.exec('ROLLBACK'); } catch { closeDb(); }
    }
    if (db?.open) scheduleIdleClose();
  }
  parentPort!.postMessage(reply);
});
