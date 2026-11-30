// Stored conversation links, the per-channel queue of message ranges to (re)link, and the inputs the linker reads.
import { MS_PER_MIN } from '@shared/units';
import { parseRawJson, type Db } from '../db';
import { REPLY_MESSAGE_TYPE, USER_MENTION } from '../queries/messageExtras';
import { authorNameTokens, messageFeatures } from './features';
import { LINK_KIND, type Link, type LinkInput } from './linker';
import { writeStatement } from '../writeStatements';

/** A channel's reach covers this share of its observed reply delays. */
export const REACH_PERCENTILE = 0.88;
/** Newest replies sampled for a channel's reach. */
export const REACH_SAMPLE = 200;
/** Fewer replies than this give no reliable reach: the archive-wide one is used. */
export const REACH_MIN_REPLIES = 20;
/** Before enough replies are linked anywhere: the fixed gap the earlier conversation view used. */
export const REACH_FALLBACK_MS = 5 * MS_PER_MIN;

const inputSql = (where: string): string => `SELECT m.id, m.author_id AS authorId, m.ts, m.content, m.raw_json,
  u.username, u.global_name AS displayName FROM messages m LEFT JOIN users u ON u.id = m.author_id ${where}`;
const REPLY_AUTHOR_SQL = 'SELECT author_id AS authorId FROM messages WHERE id = ?';
const contextWhere = (channel: string, oldest: string, ts: string, id: string): string =>
  `WHERE m.channel_id = ${channel} AND m.ts >= ${oldest} AND (m.ts, m.id) < (${ts}, ${id}) ORDER BY m.ts DESC, m.id DESC LIMIT ?`;

interface InputRow {
  id: string; authorId: string; ts: number; content: string; raw_json: string | Buffer | null;
  username: string | null; displayName: string | null;
}
interface InputPayload {
  type?: number;
  message_reference?: { message_id?: string } | null;
  attachments?: unknown;
  embeds?: unknown;
  sticker_items?: unknown;
}

const hasItems = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

function replyAuthor(db: Db, id: string): string | null {
  const parent = writeStatement(db, REPLY_AUTHOR_SQL).get(id) as { authorId: string } | undefined;
  return parent?.authorId ?? null;
}

function inputDecoder(db: Db, resolveAuthor = (id: string) => replyAuthor(db, id)): (row: InputRow) => LinkInput {
  const namesByAuthor = new Map<string, readonly string[]>();
  return (row) => {
    let names = namesByAuthor.get(row.authorId);
    if (!names) {
      names = authorNameTokens(row.username ?? '', row.displayName);
      namesByAuthor.set(row.authorId, names);
    }
    return toInput(row, names, resolveAuthor);
  };
}

function toInput(r: InputRow, authorNames: readonly string[], replyAuthorOf: (id: string) => string | null): LinkInput {
  // Decode once for reply and media facts, including compressed and damaged payloads.
  const payload = parseRawJson<InputPayload>(r.raw_json);
  const target = payload?.type === REPLY_MESSAGE_TYPE ? payload.message_reference?.message_id : undefined;
  const replyTo = typeof target === 'string' && target ? target : null;
  const repliesToAuthor = replyTo ? replyAuthorOf(replyTo) : null;
  const media = hasItems(payload?.attachments) || hasItems(payload?.embeds) || hasItems(payload?.sticker_items);
  return {
    id: r.id, authorId: r.authorId, ts: r.ts, replyTo, repliesToAuthor, text: r.content, authorNames,
    ...messageFeatures(r.content, media),
    mentions: r.content.includes('<@') ? [...new Set([...r.content.matchAll(USER_MENTION)].map((x) => x[1]!))] : NO_MENTIONS,
  };
}

const NO_MENTIONS: readonly string[] = [];

/** One stored message's input. */
export function messageInput(db: Db, id: string): LinkInput | undefined {
  const row = writeStatement(db, inputSql('WHERE m.id = ?')).get(id) as InputRow | undefined;
  return row && inputDecoder(db)(row);
}

/** Messages of a channel after the (ts, id) cursor up to `untilTs`, in time order. */
export function linkInputs(db: Db, channelId: string, after: { ts: number; id: string }, untilTs: number, limit: number): LinkInput[] {
  return (writeStatement(db, inputSql('WHERE m.channel_id = ? AND m.ts >= ? AND (m.ts, m.id) > (?, ?) AND m.ts <= ? ORDER BY m.ts, m.id LIMIT ?'))
    .all(channelId, after.ts, after.ts, after.id, untilTs, limit) as InputRow[]).map(inputDecoder(db));
}

/** The channel's messages within `reachMs` before (ts, id), at most `limit` of the newest, in time order. */
export function contextInputs(db: Db, channelId: string, at: { ts: number; id: string }, reachMs: number, limit: number): LinkInput[] {
  return (writeStatement(db, inputSql(contextWhere('?', '?', '?', '?')))
    .all(channelId, at.ts - reachMs, at.ts, at.id, limit) as InputRow[]).map(inputDecoder(db)).reverse();
}

const REPLY_WINDOWS_SQL = `SELECT target.id, (SELECT json_group_array(id) FROM (
  SELECT m.id FROM messages m ${contextWhere("request.value ->> 'channelId'", "target.ts - (request.value ->> 'reachMs')", 'target.ts', 'target.id')}
)) AS context
FROM json_each(?) request JOIN messages target ON target.id = (request.value ->> 'id') ORDER BY request.key`;

/** Load sampled reply windows with the same boundaries as contextInputs and decode each overlapping row once per batch. */
export function replyInputWindows(
  db: Db, requests: readonly { id: string; channelId: string; reachMs: number }[], limit: number,
): { m: LinkInput; candidates: LinkInput[] }[] {
  return db.transaction(() => {
    const selected = writeStatement(db, REPLY_WINDOWS_SQL).all(limit, JSON.stringify(requests)) as { id: string; context: string }[];
    const windows = selected.map(({ id, context }) => ({ id, candidates: (JSON.parse(context) as string[]).reverse() }));
    const ids = new Set(windows.flatMap(({ id, candidates }) => [id, ...candidates]));
    const rows = writeStatement(db, inputSql('JOIN json_each(?) ids ON m.id = ids.value')).all(JSON.stringify([...ids])) as InputRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const authors = new Map<string, string | null>();
    const resolveAuthor = (id: string): string | null => {
      const nearby = byId.get(id);
      if (nearby) return nearby.authorId;
      if (!authors.has(id)) authors.set(id, replyAuthor(db, id));
      return authors.get(id)!;
    };
    const decode = inputDecoder(db, resolveAuthor);
    const inputs = new Map<string, LinkInput>();
    const input = (id: string): LinkInput => {
      let value = inputs.get(id);
      if (!value) {
        value = decode(byId.get(id)!);
        inputs.set(id, value);
      }
      return value;
    };
    return windows.map(({ id, candidates }) => ({ m: input(id), candidates: candidates.map(input) }));
  })();
}

/** A thread started from a message: its first message and the starter (a thread shares its starter's id). */
export function threadStart(db: Db, channelId: string): { firstId: string; starterId: string } | undefined {
  const starter = db.prepare(`SELECT s.id FROM channels c JOIN messages s ON s.id = c.id AND s.channel_id = c.parent_id WHERE c.id = ?`)
    .pluck().get(channelId) as string | undefined;
  if (!starter) return undefined;
  const firstId = db.prepare('SELECT id FROM messages WHERE channel_id = ? ORDER BY ts, id LIMIT 1').pluck().get(channelId) as string | undefined;
  return firstId ? { firstId, starterId: starter } : undefined;
}

/** Delays of the channel's newest linked replies to earlier messages of the same channel. */
function replyDelays(db: Db, channelId: string | null): number[] {
  return writeStatement(db, `SELECT l.ts - p.ts FROM conversation_links l JOIN messages p ON p.id = l.parent_id
    WHERE l.kind = '${LINK_KIND.reply}' AND p.channel_id = l.channel_id AND l.ts >= p.ts ${channelId ? 'AND l.channel_id = ?' : ''}
    ORDER BY l.ts DESC LIMIT ?`).pluck().all(...(channelId ? [channelId] : []), REACH_SAMPLE) as number[];
}

const percentile = (values: readonly number[], share: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
};

/** How far back the channel's replies reach, from its own reply delays (plus `extra`, not yet stored). */
export function channelReach(db: Db, channelId: string, extra: readonly number[] = []): number {
  const own = [...extra, ...replyDelays(db, channelId)];
  if (own.length >= REACH_MIN_REPLIES) return percentile(own, REACH_PERCENTILE);
  const all = replyDelays(db, null);
  return all.length >= REACH_MIN_REPLIES ? percentile(all, REACH_PERCENTILE) : REACH_FALLBACK_MS;
}

/** Marks a channel's messages from `fromTs` to `untilTs` for (re)linking; later messages within its reach follow. */
export function queueConversationLinks(db: Db, channelId: string, fromTs: number, untilTs = fromTs): void {
  writeStatement(db, `INSERT INTO conversation_link_queue (channel_id, from_ts, until_ts) VALUES (?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET from_ts = min(from_ts, excluded.from_ts), until_ts = max(until_ts, excluded.until_ts)
    WHERE excluded.from_ts < from_ts OR excluded.until_ts > until_ts`)
    .run(channelId, fromTs, untilTs);
}

/** A stored message changed (an edit's mentions): it and later messages within its reach are relinked. */
export function queueMessageRelink(db: Db, messageId: string): void {
  const m = writeStatement(db, 'SELECT channel_id AS channelId, ts FROM messages WHERE id = ?').get(messageId) as { channelId: string; ts: number } | undefined;
  if (m) queueConversationLinks(db, m.channelId, m.ts);
}

/** Every channel with messages, over all its messages (a new linker version relinks everything). */
export function queueAllConversationLinks(db: Db): void {
  db.exec(`INSERT INTO conversation_link_queue (channel_id, from_ts, until_ts) SELECT channel_id, MIN(ts), MAX(ts) FROM messages GROUP BY channel_id
    ON CONFLICT(channel_id) DO UPDATE SET from_ts = min(from_ts, excluded.from_ts), until_ts = max(until_ts, excluded.until_ts)`);
}

export function writeLinks(db: Db, channelId: string, links: readonly Link[], ts: ReadonlyMap<string, number>): void {
  const put = db.prepare('INSERT OR REPLACE INTO conversation_links (message_id, channel_id, ts, parent_id, kind, confidence) VALUES (?, ?, ?, ?, ?, ?)');
  for (const l of links) put.run(l.messageId, channelId, ts.get(l.messageId)!, l.parentId, l.kind, l.confidence);
}

/** A stored Discord reply to an earlier message of its own channel. */
export interface StoredReply { id: string; channelId: string; ts: number; parentId: string }

/** Every stored same-channel reply, newest first. */
export function storedReplies(db: Db): StoredReply[] {
  return db.prepare(`SELECT l.message_id AS id, l.channel_id AS channelId, l.ts, l.parent_id AS parentId FROM conversation_links l
    JOIN messages p ON p.id = l.parent_id AND p.channel_id = l.channel_id AND p.ts <= l.ts
    WHERE l.kind = '${LINK_KIND.reply}' AND l.parent_id <> l.message_id ORDER BY l.ts DESC`).all() as StoredReply[];
}

export const storedReplyCount = (db: Db): number =>
  db.prepare(`SELECT COUNT(*) FROM conversation_links WHERE kind = '${LINK_KIND.reply}'`).pluck().get() as number;
