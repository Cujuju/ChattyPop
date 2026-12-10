// Who each message pings (its payload's `mentions`, `mention_roles`, `mention_everyone`): message_mentions and message_group_pings,
// kept at ingest and first filled from stored payloads.
import { changedMessages, type NoteArchiveChange } from '@shared/archiveChanges';
import { utcDay } from '../archiveChangeSource';
import { getSetting, parseRawJson, setSetting, type Db } from '../db';
import { writeStatement } from '../writeStatements';

/** Who a payload pings; an absent field says nothing (a partial update). */
export interface MentioningMessage {
  id: string;
  channel_id: string;
  mentions?: readonly { id?: unknown }[];
  mention_roles?: readonly unknown[];
  mention_everyone?: unknown;
}

/** message_group_pings target for an @everyone or @here ping; role targets are Discord role ids (snowflakes), so never this. */
export const EVERYONE_TARGET = 'everyone';

/** Settings key: the last messages.seq the first fill has read. Absent once every stored payload has been read. */
export const MENTION_FILL_KEY = 'archive.mentionFillAfterSeq';
/** Messages read per synchronous fill step, matching the archive's other background scans. */
export const MENTION_FILL_BATCH = 500;

const strings = (list: readonly unknown[]): string[] => [...new Set(list.filter((v): v is string => typeof v === 'string'))];

/** Replaces the message's user mention rows with its payload's list; returns whether any row changed. */
function deriveUserMentions(db: Db, m: MentioningMessage, authorId: string, at: () => number): boolean {
  if (!Array.isArray(m.mentions)) return false;
  const ids = strings(m.mentions.map((u) => u?.id));
  let changed = writeStatement(db, 'DELETE FROM message_mentions WHERE message_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))')
    .run(m.id, JSON.stringify(ids)).changes > 0;
  if (!ids.length) return changed;
  const add = writeStatement(db, `INSERT INTO message_mentions (message_id, user_id, channel_id, author_id, ts) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (message_id, user_id) DO NOTHING`);
  const ts = at();
  for (const id of ids) changed = add.run(m.id, id, m.channel_id, authorId, ts).changes > 0 || changed;
  return changed;
}

/** Replaces the message's role and @everyone rows with what its payload says of each; returns whether any row changed. */
function deriveGroupPings(db: Db, m: MentioningMessage, at: () => number): boolean {
  const roles = Array.isArray(m.mention_roles) ? strings(m.mention_roles) : null;
  const everyone = typeof m.mention_everyone === 'boolean' ? m.mention_everyone : null;
  let changed = false;
  if (roles) {
    changed = writeStatement(db, 'DELETE FROM message_group_pings WHERE message_id = ? AND target != ? AND target NOT IN (SELECT value FROM json_each(?))')
      .run(m.id, EVERYONE_TARGET, JSON.stringify(roles)).changes > 0;
  }
  if (everyone === false) {
    changed = writeStatement(db, 'DELETE FROM message_group_pings WHERE message_id = ? AND target = ?').run(m.id, EVERYONE_TARGET).changes > 0 || changed;
  }
  const targets = [...(roles ?? []), ...(everyone ? [EVERYONE_TARGET] : [])];
  if (!targets.length) return changed;
  const add = writeStatement(db, `INSERT INTO message_group_pings (message_id, target, channel_id, ts) VALUES (?, ?, ?, ?)
    ON CONFLICT (message_id, target) DO NOTHING`);
  const ts = at();
  for (const t of targets) changed = add.run(m.id, t, m.channel_id, ts).changes > 0 || changed;
  return changed;
}

/** Replaces the message's ping rows with what its payload says; returns whether any row changed. `at`: its stored time. */
export function deriveMentions(db: Db, m: MentioningMessage, authorId: string, at: () => number): boolean {
  const users = deriveUserMentions(db, m, authorId, at);
  return deriveGroupPings(db, m, at) || users;
}

interface StoredPayload { id: string; channel_id: string; author_id: string; ts: number; raw_json: string | Buffer }

/** Derives one stored payload's pings; a damaged payload pings no one. Returns whether any row changed. */
function fillFrom(db: Db, r: StoredPayload): boolean {
  const payload = parseRawJson<Omit<MentioningMessage, 'id' | 'channel_id'>>(r.raw_json);
  if (payload === null) return false;
  const { mentions, mention_roles, mention_everyone } = payload;
  return deriveMentions(db, { id: r.id, channel_id: r.channel_id, mentions, mention_roles, mention_everyone }, r.author_id, () => r.ts);
}

/** Before retention removes these messages' payloads: derives those the first fill hasn't read yet, so their pings stay. */
export function fillBeforeRemoval(db: Db, messageIds: readonly string[]): void {
  const after = getSetting(db, MENTION_FILL_KEY);
  if (typeof after !== 'number') return;
  const rows = db.prepare(`SELECT id, channel_id, author_id, ts, raw_json FROM messages
    WHERE seq > ? AND raw_json IS NOT NULL AND id IN (SELECT value FROM json_each(?))`).all(after, JSON.stringify(messageIds)) as StoredPayload[];
  for (const r of rows) fillFrom(db, r);
}

const yieldToQueue = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Reads stored payloads into the ping tables after their migrations, a batch per step, yielding between steps. */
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
