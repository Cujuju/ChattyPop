// Archive message pages with attachments, host judgments and plugin labels.
import { pollFrom, pollResultFrom, type RawPoll } from '@shared/polls';
import type { ArchiveAttachment, ArchiveMessage, MessageWindow, MessagePageQuery } from '@shared/contract';
import type { MessageAnnotation } from '@shared/plugins';
import type { Db } from '../db';
import { parseRawJson } from '../rawJson';
import { inListSql, listParam } from './idList';
import { decorateMessages, type MessageSnapshot } from './messageDecorations';
import { authorStyleSql, displayNameSql, resolveAuthorStyles } from './names';
import { roleColors } from './nameStyle';
import { visibleMessageSql } from './privacy';
import { componentsFrom } from '@shared/components';
import { isAnimatedImage, isSpoiler } from '@shared/media';
import { VERIFIED_BOT_FLAG } from '@shared/discord';
import { REPLY_MESSAGE_TYPE, embedsFrom, nameFontFrom, serverTagFrom, interactionFrom, parseJson, mentionIdsFrom, mentionNames, mentionRoleIdsFrom, mentionsFrom, reactionsFrom, repliesFor, stickersFrom } from './messageExtras';

/** The author's columns of a single-user lookup (ownAuthor). */
interface AuthorRow {
  authorId: string;
  username: string | null;
  displayName: string;
  avatar: string | null;
  roleColorsJson: string | null;
  enhancedRoles: number;
  nameStyle: string | null;
  decoration: string | null;
  roleIconJson: string | null;
  tagGuildId: string | null;
  tag: string | null;
  tagBadge: string | null;
  bot: number | null;
  publicFlags: number | null;
}

interface RawRow {
  id: string;
  channelId: string;
  ts: number;
  editedTs: number | null;
  deletedAt: number | null;
  prunedAt: number | null;
  content: string;
  authorId: string;
  rawJson: string | Buffer | null;
  username: string | null;
  globalName: string | null;
  avatar: string | null;
  nameStyle: string | null;
  decoration: string | null;
  tagGuildId: string | null;
  tag: string | null;
  tagBadge: string | null;
}

type RawPayload = Record<string, unknown>;

const isRecord = (v: unknown): v is RawPayload => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every column an ArchiveMessage is built from; callers add the WHERE clause. raw_json is decoded once in JS. */
const SELECT_MESSAGE = `SELECT m.id, m.channel_id AS channelId, m.ts, m.edited_ts AS editedTs, m.deleted_at AS deletedAt,
                         m.pruned_at AS prunedAt, m.content, m.author_id AS authorId, m.raw_json AS rawJson,
                         u.username, u.global_name AS globalName, u.avatar, u.name_style AS nameStyle, u.decoration,
                         u.tag_guild_id AS tagGuildId, u.tag, u.tag_badge AS tagBadge
                  FROM messages m LEFT JOIN users u ON u.id = m.author_id`;

/** A message's author as the Archive draws them in the row's channel: name, avatar and style there. */
const authorFrom = (r: AuthorRow): ArchiveMessage['author'] => ({
  id: r.authorId,
  name: r.displayName,
  username: r.username,
  avatar: r.avatar,
  ...roleColors(r.roleColorsJson, r.enhancedRoles === 1),
  font: nameFontFrom(r.nameStyle),
  decoration: r.decoration,
  roleIcon: parseJson(r.roleIconJson) as ArchiveMessage['author']['roleIcon'],
  tag: serverTagFrom(r.tagGuildId, r.tag, r.tagBadge),
  app: r.bot === 1 ? { verified: ((r.publicFlags ?? 0) & VERIFIED_BOT_FLAG) !== 0 } : null,
});

/** The owner as the author of a message they post in `channelId`, drawn as their archived messages there are; null before the archive knows them. */
export function ownAuthor(db: Db, selfId: string | null, channelId: string): ArchiveMessage['author'] | null {
  if (selfId === null) return null;
  const row = db
    .prepare(
      `SELECT u.id AS authorId, u.username, ${displayNameSql('@self', '@channel')} AS displayName, u.avatar, ${authorStyleSql('@self', '@channel')},
       NULL AS bot, NULL AS publicFlags FROM users u WHERE u.id = @self`,
    )
    .get({ self: selfId, channel: channelId }) as AuthorRow | undefined;
  return row ? authorFrom(row) : null;
}

/** Archived messages by id, as the Archive shows them; ids not in the archive, or hidden by privacy mode, are left out. */
export function messagesByIds(db: Db, ids: string[]): ArchiveMessage[] {
  return decorateMessages(messageSnapshotByIds(db, ids));
}

/** Serializable archive data; live plugin callbacks belong to Core after the helper has replied. */
export function messageSnapshotByIds(db: Db, ids: string[]): MessageSnapshot {
  return snapshot(db, ids.length ? db.prepare(`${SELECT_MESSAGE} WHERE ${inListSql('m.id')} AND ${visibleMessageSql('m')}`).all(listParam(ids)) as RawRow[] : []);
}

/** Returns chronological message pages with revisions/attachments. before/after bound ids; around centers citation jumps; default selects newest messages. */
export function messagePage(db: Db, q: MessagePageQuery): ArchiveMessage[] {
  return decorateMessages(messagePageSnapshot(db, q));
}

/** Page selection and hydration share the helper's committed snapshot. */
export function messagePageSnapshot(db: Db, q: MessagePageQuery): MessageSnapshot {
  const select = `${SELECT_MESSAGE} WHERE m.channel_id = ? AND ${visibleMessageSql('m')}`;
  const newestFirst = 'ORDER BY m.ts DESC, length(m.id) DESC, m.id DESC';
  const oldestFirst = 'ORDER BY m.ts ASC, length(m.id) ASC, m.id ASC';
  // Before / after an anchor in that order (ts, then id as a number: shorter is smaller, then digits).
  const olderThan = '(m.ts < ? OR (m.ts = ? AND (length(m.id) < length(?) OR (length(m.id) = length(?) AND m.id < ?))))';
  const newerThan = '(m.ts > ? OR (m.ts = ? AND (length(m.id) > length(?) OR (length(m.id) = length(?) AND m.id > ?))))';
  let rows: RawRow[];
  if (q.around) {
    const anchor = db.prepare('SELECT ts FROM messages WHERE id = ?').get(q.around) as { ts: number } | undefined;
    if (!anchor) return messagePageSnapshot(db, { channelId: q.channelId, limit: q.limit });
    const half = Math.ceil(q.limit / 2);
    // The anchor and older in one half, newer in the other: the same order as before/after, so ties keep the anchor.
    const at = [anchor.ts, anchor.ts, q.around, q.around, q.around];
    const older = db.prepare(`${select} AND NOT ${newerThan} ${newestFirst} LIMIT ?`).all(q.channelId, ...at, half) as RawRow[];
    const newer = db.prepare(`${select} AND ${newerThan} ${oldestFirst} LIMIT ?`).all(q.channelId, ...at, q.limit - half) as RawRow[];
    rows = [...older.reverse(), ...newer];
  } else if (q.before) {
    const anchor = db.prepare('SELECT ts FROM messages WHERE id = ?').get(q.before) as { ts: number } | undefined;
    if (!anchor) return { items: [], judgments: [] };
    rows = (
      db
        .prepare(`${select} AND ${olderThan} ${newestFirst} LIMIT ?`)
        .all(q.channelId, anchor.ts, anchor.ts, q.before, q.before, q.before, q.limit) as RawRow[]
    ).reverse();
  } else if (q.after) {
    const anchor = db.prepare('SELECT ts FROM messages WHERE id = ?').get(q.after) as { ts: number } | undefined;
    if (!anchor) return { items: [], judgments: [] };
    rows = db
      .prepare(`${select} AND ${newerThan} ${oldestFirst} LIMIT ?`)
      .all(q.channelId, anchor.ts, anchor.ts, q.after, q.after, q.after, q.limit) as RawRow[];
  } else {
    rows = (db.prepare(`${select} ${newestFirst} LIMIT ?`).all(q.channelId, q.limit) as RawRow[]).reverse();
  }
  return snapshot(db, rows);
}

/** Returns a restore window and its newest boundary without a second renderer round trip. */
export function messageWindow(db: Db, q: MessagePageQuery): MessageWindow {
  const { snapshot, reachesNewest } = messageWindowSnapshot(db, q);
  return { items: decorateMessages(snapshot), reachesNewest };
}

export function messageWindowSnapshot(db: Db, q: MessagePageQuery): { snapshot: MessageSnapshot; reachesNewest: boolean } {
  const snapshot = messagePageSnapshot(db, q);
  const newest = db.prepare(`SELECT m.id FROM messages m WHERE m.channel_id = ? AND ${visibleMessageSql('m')}
    ORDER BY m.ts DESC, length(m.id) DESC, m.id DESC LIMIT 1`).get(q.channelId) as { id: string } | undefined;
  return { snapshot, reachesNewest: !newest || snapshot.items.some((m) => m.id === newest.id) };
}

interface ParsedRow {
  row: RawRow;
  raw: RawPayload | null;
  type: number | null;
  refMessageId: string | null;
  replyToId: string | null;
}

function indexByMessage<T extends { messageId: string }, U>(rows: readonly T[], map: (row: T) => U): Map<string, U[]> {
  const out = new Map<string, U[]>();
  for (const row of rows) {
    let list = out.get(row.messageId);
    if (!list) { list = []; out.set(row.messageId, list); }
    list.push(map(row));
  }
  return out;
}

function snapshot(db: Db, rows: RawRow[]): MessageSnapshot {
  if (!rows.length) return { items: [], judgments: [] };
  const parsed: ParsedRow[] = rows.map((row) => {
    const decoded = parseRawJson<unknown>(row.rawJson);
    const raw = isRecord(decoded) ? decoded : null;
    const type = typeof raw?.type === 'number' ? raw.type : null;
    const ref = isRecord(raw?.message_reference) ? raw.message_reference : null;
    const refMessageId = typeof ref?.message_id === 'string' ? ref.message_id : null;
    const replyToId = type === REPLY_MESSAGE_TYPE ? refMessageId : null;
    return { row, raw, type, refMessageId, replyToId };
  });

  const ids = listParam(rows.map((r) => r.id));
  const ofIds = inListSql('message_id');
  const revisions = indexByMessage(
    db
      .prepare(`SELECT message_id AS messageId, content, edited_ts AS editedTs, seen_at AS seenAt FROM message_revisions WHERE ${ofIds} ORDER BY seen_at`)
      .all(ids) as { messageId: string; content: string; editedTs: number | null; seenAt: number }[],
    ({ content, editedTs, seenAt }) => ({ content, editedTs, seenAt }),
  );
  const attachments = indexByMessage(
    db
      .prepare(
        `SELECT id, message_id AS messageId, filename, content_type AS contentType, size, width, height, sha256, status,
         stored_ext AS storedExt, stored_bytes AS storedBytes, compressed_at IS NOT NULL AS compressed,
         description, flags, removed_at IS NOT NULL AS removed
         FROM attachments WHERE ${ofIds} ORDER BY rowid`,
      )
      .all(ids) as (Omit<ArchiveAttachment, 'notes' | 'removed' | 'spoiler' | 'compressed'> & { messageId: string; removed: 0 | 1; compressed: 0 | 1; flags: number | null })[],
    ({ messageId: _m, flags, ...a }) => ({
      ...a,
      spoiler: isSpoiler({ filename: a.filename, flags }),
      animated: isAnimatedImage({ ...a, flags }),
      removed: a.removed === 1,
      compressed: a.compressed === 1,
      notes: [],
    }),
  );
  const annotations = indexByMessage(
    db
      .prepare(`SELECT message_id AS messageId, plugin_id AS pluginId, label, text FROM plugin_annotations WHERE ${ofIds} ORDER BY created_at`)
      .all(ids) as (MessageAnnotation & { messageId: string })[],
    ({ messageId: _m, ...a }) => a,
  );
  const judgments = db
    .prepare(`SELECT message_id AS messageId, subject, value, label FROM jev_judgments WHERE ${ofIds}`)
    .all(ids) as MessageSnapshot['judgments'];

  const styleFor = resolveAuthorStyles(db, rows);
  const fontByStyle = new Map<string, ArchiveMessage['author']['font']>();
  const fontOf = (nameStyle: string | null): ArchiveMessage['author']['font'] => {
    if (!nameStyle) return null;
    if (fontByStyle.has(nameStyle)) return fontByStyle.get(nameStyle)!;
    const font = nameFontFrom(nameStyle);
    fontByStyle.set(nameStyle, font);
    return font;
  };

  const replyRefs: { replyToId: string; ref: unknown }[] = [];
  const rowsByChannel = new Map<string, ParsedRow[]>();
  for (const p of parsed) {
    if (p.replyToId) replyRefs.push({ replyToId: p.replyToId, ref: p.raw?.referenced_message ?? null });
    let list = rowsByChannel.get(p.row.channelId);
    if (!list) { list = []; rowsByChannel.set(p.row.channelId, list); }
    list.push(p);
  }
  const replies = repliesFor(db, replyRefs);

  // One name lookup per channel (its server's nicknames) covers every message and reply preview from it.
  const names = new Map<string, Record<string, string>>();
  for (const [channelId, own] of rowsByChannel) {
    const texts: string[] = [];
    const known: Record<string, string> = {};
    for (const p of own) {
      texts.push(p.row.content);
      if (p.replyToId && replies.has(p.replyToId)) texts.push(replies.get(p.replyToId)!.content);
      if (p.raw?.mentions) Object.assign(known, mentionsFrom(p.raw.mentions));
    }
    names.set(channelId, mentionNames(db, texts, known, channelId));
  }
  // Each message and reply gets its own copy: the renderer's keyed reconcile edits nested objects in place, so a shared one is rewritten for every row holding it.
  const ownNames = (channelId: string): Record<string, string> => ({ ...names.get(channelId)! });

  const items: ArchiveMessage[] = parsed.map(({ row: r, raw, type, refMessageId, replyToId }) => {
    const style = styleFor(r.channelId, r.authorId);
    const rawAuthor = isRecord(raw?.author) ? raw.author : null;
    const isBot = rawAuthor?.bot === true || rawAuthor?.bot === 1;
    const publicFlags = typeof rawAuthor?.public_flags === 'number' ? rawAuthor.public_flags : 0;
    const rawNonce = raw?.nonce;
    const nonce = typeof rawNonce === 'string' || typeof rawNonce === 'number' ? String(rawNonce) : null;
    const applicationId = typeof raw?.application_id === 'string' ? raw.application_id : null;
    const components = componentsFrom(raw?.components);
    const font = fontOf(r.nameStyle);
    return {
      id: r.id,
      ...(nonce === null ? {} : { nonce }),
      channelId: r.channelId,
      ts: r.ts,
      editedTs: r.editedTs,
      deletedAt: r.deletedAt,
      prunedAt: r.prunedAt,
      content: r.content,
      author: {
        id: r.authorId,
        name: style.nick ?? r.globalName ?? r.username ?? r.authorId,
        username: r.username,
        avatar: r.avatar,
        color: style.color,
        gradient: style.gradient ? [...style.gradient] : null,
        font: font ? { ...font } : null,
        decoration: r.decoration,
        roleIcon: style.roleIcon ? { ...style.roleIcon } : null,
        tag: serverTagFrom(r.tagGuildId, r.tag, r.tagBadge),
        app: isBot ? { verified: (publicFlags & VERIFIED_BOT_FLAG) !== 0 } : null,
      },
      replyToId,
      reply: replyToId && replies.has(replyToId) ? { ...replies.get(replyToId)!, mentions: ownNames(r.channelId) } : null,
      reactions: reactionsFrom(raw?.reactions),
      mentions: ownNames(r.channelId),
      mentionIds: mentionIdsFrom(raw?.mentions),
      mentionRoleIds: mentionRoleIdsFrom(raw?.mention_roles),
      mentionsEveryone: raw?.mention_everyone === true || raw?.mention_everyone === 1,
      embeds: embedsFrom(raw?.embeds),
      stickers: stickersFrom(raw?.sticker_items),
      revisions: revisions.get(r.id) ?? [],
      attachments: attachments.get(r.id) ?? [],
      notes: [],
      annotations: annotations.get(r.id) ?? [],
      labels: [],
      flags: typeof raw?.flags === 'number' ? raw.flags : 0,
      // A bot's own message (not an answer to an interaction) is sent by its app, whose id is the bot's.
      applicationId: applicationId ?? (components.length ? r.authorId : null),
      components,
      interaction: interactionFrom(raw?.interaction_metadata, raw?.interaction),
      poll: pollFrom(raw?.poll as RawPoll | null | undefined),
      pollResult: pollResultFrom(type, raw?.embeds, refMessageId),
    };
  });
  return { items, judgments };
}
