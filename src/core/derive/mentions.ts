// Who each message mentions (its payload's `mentions`): message_mentions, kept at ingest and first filled from stored payloads.
import { changedMessages, type NoteArchiveChange } from '@shared/archiveChanges';
import { utcDay } from '../archiveChangeSource';
import { getSetting, parseRawJson, setSetting, type Db } from '../db';
import { writeStatement } from '../writeStatements';

/** The people a payload mentions, by id; `mentions` absent says nothing (a partial update). */
export interface MentioningMessage {
  id: string;
  channel_id: string;
  mentions?: readonly { id?: unknown }[];
}

/** Settings key: the last messages.seq the first fill has read. Absent once every stored payload has been read. */
export const MENTION_FILL_KEY = 'archive.mentionFillAfterSeq';
/** Messages read per synchronous fill step, matching the archive's other background scans. */
export const MENTION_FILL_BATCH = 500;

/** Replaces the message's mention rows with its payload's list; returns whether any row changed. */
export function deriveMentions(db: Db, m: MentioningMessage, authorId: string, ts: () => number): boolean {
  if (!Array.isArray(m.mentions)) return false;
  const ids = [...new Set(m.mentions.flatMap((u) => typeof u?.id === 'string' ? [u.id] : []))];
  let changed = writeStatement(db, 'DELETE FROM message_mentions WHERE message_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))')
    .run(m.id, JSON.stringify(ids)).changes > 0;
  if (!ids.length) return changed;
  const add = writeStatement(db, `INSERT INTO message_mentions (message_id, user_id, channel_id, author_id, ts) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (message_id, user_id) DO NOTHING`);
  const at = ts();
  for (const id of ids) changed = add.run(m.id, id, m.channel_id, authorId, at).changes > 0 || changed;
  return changed;
}

interface StoredPayload extends MentioningMessage { author_id: string; ts: number; raw_json: string | Buffer }

/** Derives one stored payload's mentions; a damaged payload mentions no one. Returns whether any row changed. */
function fillFrom(db: Db, r: StoredPayload): boolean {
  const payload = parseRawJson<{ mentions?: MentioningMessage['mentions'] }>(r.raw_json);
  return payload !== null && deriveMentions(db, { id: r.id, channel_id: r.channel_id, mentions: payload.mentions }, r.author_id, () => r.ts);
}

/** Before retention removes these messages' payloads: derives those the first fill hasn't read yet, so their mentions stay. */
export function fillBeforeRemoval(db: Db, messageIds: readonly string[]): void {
  const after = getSetting(db, MENTION_FILL_KEY);
  if (typeof after !== 'number') return;
  const rows = db.prepare(`SELECT id, channel_id, author_id, ts, raw_json FROM messages
    WHERE seq > ? AND raw_json IS NOT NULL AND id IN (SELECT value FROM json_each(?))`).all(after, JSON.stringify(messageIds)) as StoredPayload[];
  for (const r of rows) fillFrom(db, r);
}

const yieldToQueue = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Reads stored payloads into message_mentions after the table's migration, a batch per step, yielding between steps. */
export class MentionFillJob {
  private current: Promise<void> | null = null;

  /** @param db null while the archive is closed or moving */
  constructor(private readonly db: () => Db | null, private readonly changed: NoteArchiveChange) {}

  /** Fills until every stored payload is read; concurrent calls share one run. A failure ends it until the next start. */
  run(): Promise<void> {
    this.current ??= this.drain()
      .catch((err) => console.error('[mentions] first fill stopped', err))
      .finally(() => { this.current = null; });
    return this.current;
  }

  private async drain(): Promise<void> {
    for (;;) {
      const db = this.db();
      if (!db || !this.step(db)) return;
      await yieldToQueue();
    }
  }

  /** One batch in one transaction, its cursor advanced with it; returns whether more remain. */
  private step(db: Db): boolean {
    const after = getSetting(db, MENTION_FILL_KEY);
    if (typeof after !== 'number') return false;
    const notes: Parameters<NoteArchiveChange>[] = [];
    const more = db.transaction(() => {
      const rows = db.prepare(`SELECT seq, id, channel_id, author_id, ts, raw_json FROM messages
        WHERE seq > ? AND raw_json IS NOT NULL ORDER BY seq LIMIT ?`).all(after, MENTION_FILL_BATCH) as (StoredPayload & { seq: number })[];
      const byDay = new Map<string, { channelId: string; day: string; ids: string[] }>();
      for (const r of rows) {
        if (!fillFrom(db, r)) continue;
        const day = utcDay(r.ts);
        const key = `${r.channel_id}\n${day}`;
        const group = byDay.get(key) ?? { channelId: r.channel_id, day, ids: [] };
        group.ids.push(r.id);
        byDay.set(key, group);
      }
      for (const g of byDay.values()) notes.push([changedMessages(g.channelId, g.ids), ['mentions'], { day: g.day }]);
      const done = rows.length < MENTION_FILL_BATCH;
      if (done) db.prepare('DELETE FROM settings WHERE key = ?').run(MENTION_FILL_KEY);
      else setSetting(db, MENTION_FILL_KEY, rows.at(-1)!.seq);
      return !done;
    })();
    for (const n of notes) this.changed(...n);
    return more;
  }
}
