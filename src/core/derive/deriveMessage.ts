import { writeStatement } from '../writeStatements';
import { MS_PER_S } from '@shared/units';
import type { ArchiveChangeKind } from '@shared/contract';
import { snowflakeToMs } from '@shared/discord';
import { CUSTOM_EMOJI, type CustomEmoji } from '@shared/emoji';
import type { Db } from '../db';
import { extractLinks } from './links';
import { LINK_METADATA_FIELDS, LINK_METADATA_UPDATES, reconcileLinkMetadata } from './linkMetadata';
import { deriveMentions, type MentioningMessage } from './mentions';

interface RawAttachment {
  id: string;
  filename: string;
  content_type?: string;
  size?: number;
  width?: number | null;
  height?: number | null;
  url: string;
  /** Alt text. */
  description?: string | null;
  /** Discord's attachment flags (a spoiler's included). */
  flags?: number;
}

export interface DerivableMessage extends MentioningMessage {
  author?: { id: string; bot?: boolean };
  content?: string;
  attachments?: RawAttachment[];
  embeds?: unknown;
  reactions?: { emoji?: { id?: string | null; name?: string | null; animated?: boolean } }[];
}

/** Custom emoji used in the text and in reactions (Unicode emoji render from the system font). */
function customEmojis(m: DerivableMessage): CustomEmoji[] {
  const found: CustomEmoji[] = [];
  if (m.content?.includes('<')) {
    for (const x of m.content.matchAll(CUSTOM_EMOJI)) found.push({ id: x[3]!, name: x[2]!, animated: x[1] === 'a' });
  }
  for (const r of m.reactions ?? []) {
    if (r.emoji?.id && r.emoji.name) found.push({ id: r.emoji.id, name: r.emoji.name, animated: Boolean(r.emoji.animated) });
  }
  return found;
}

/** On an attachment upsert: a failed download whose URL changed (SET expressions read the row before the update). */
const REQUEUE = "status = 'failed' AND url IS NOT excluded.url";

const UPSERT_ATTACHMENT = `INSERT INTO attachments (id, message_id, channel_id, filename, content_type, size, width, height, url, description, flags, ts)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET url = excluded.url, filename = excluded.filename, description = excluded.description, flags = excluded.flags,
    status = CASE WHEN ${REQUEUE} THEN 'pending' ELSE status END, attempts = CASE WHEN ${REQUEUE} THEN 0 ELSE attempts END,
    retry_at = CASE WHEN ${REQUEUE} THEN NULL ELSE retry_at END, error = CASE WHEN ${REQUEUE} THEN NULL ELSE error END
  WHERE url IS NOT excluded.url OR filename IS NOT excluded.filename OR description IS NOT excluded.description OR flags IS NOT excluded.flags`;

const UPSERT_LINK = `INSERT INTO links (url, platform, title, description, thumbnail_url, site, first_message_id, first_channel_id, first_author_id, first_ts)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(url) DO UPDATE SET
    -- Backfill stores older messages after newer ones; the earliest share is the link's "first".
    first_message_id = CASE WHEN excluded.first_ts < links.first_ts THEN excluded.first_message_id ELSE links.first_message_id END,
    first_channel_id = CASE WHEN excluded.first_ts < links.first_ts THEN excluded.first_channel_id ELSE links.first_channel_id END,
    first_author_id = CASE WHEN excluded.first_ts < links.first_ts THEN excluded.first_author_id ELSE links.first_author_id END,
    first_ts = MIN(links.first_ts, excluded.first_ts),
    ${LINK_METADATA_UPDATES}
  WHERE excluded.first_ts < links.first_ts OR ${LINK_METADATA_FIELDS.map((f) => `(excluded.${f} IS NOT NULL AND excluded.${f} IS NOT links.${f})`).join(' OR ')}
  RETURNING id, EXISTS (SELECT 1 FROM message_links ml WHERE ml.link_id = links.id) AS hadShares`;

const SHARE_FIELDS = LINK_METADATA_FIELDS.map((f) => `metadata_${f}`);
const UPSERT_SHARE = `INSERT INTO message_links (message_id, link_id, ${SHARE_FIELDS.join(', ')})
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id, link_id) DO UPDATE SET
    ${SHARE_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}
  WHERE ${SHARE_FIELDS.map((f) => `${f} IS NOT excluded.${f}`).join(' OR ')}`;

const RELATED_SHARES = `SELECT m.channel_id AS channelId, date(m.ts / ${MS_PER_S}, 'unixepoch') AS day, json_group_array(m.id) AS ids
  FROM message_links ml JOIN messages m ON m.id = ml.message_id WHERE ml.link_id = ? GROUP BY m.channel_id, day`;

// Linkify's HTTP URLs start with a scheme, a dotted hostname, or localhost.
const URL_CANDIDATE = /:\/\/|\.\S|localhost/i;

export interface DerivedChange {
  kinds: ArchiveChangeKind[];
  insertOnly: boolean;
  /** Shares of existing URLs this message links, by channel and UTC day. */
  relatedLinks: { channelId: string; day: string; messageIds: string[] }[];
}

interface DeriveOptions {
  storedTs?: number;
  priorMedia?: { hadAttachments: number; hadLinks: number };
  reportRelatedLinks?: boolean;
}

/** Updates attachment, link and mention rows idempotently. A failed attachment retries when Discord reissues its URL. */
export function deriveMessage(db: Db, m: DerivableMessage, authorId: string, options: DeriveOptions = {}): DerivedChange {
  const kinds: ArchiveChangeKind[] = [];
  let insertOnly = true;
  const relatedLinks: DerivedChange['relatedLinks'] = [];
  const storedTs = (): number =>
    options.storedTs ?? (writeStatement(db, 'SELECT ts FROM messages WHERE id = ?').pluck().get(m.id) as number | undefined) ?? snowflakeToMs(m.id);
  let attachmentsChanged = Boolean(m.attachments?.length);
  if (m.attachments?.length) {
    const addAttachment = writeStatement(db, UPSERT_ATTACHMENT);
    const ts = storedTs();
    for (const a of m.attachments) {
      addAttachment.run(a.id, m.id, m.channel_id, a.filename, a.content_type ?? null, a.size ?? null, a.width ?? null, a.height ?? null, a.url, a.description ?? null, a.flags ?? null, ts);
    }
  }
  // Only a payload that lists attachments says which remain; a partial update without the field says nothing.
  if (options.priorMedia?.hadAttachments !== 0 && Array.isArray(m.attachments)) {
    const removed = writeStatement(db, 
      `UPDATE attachments SET removed_at = ? WHERE message_id = ? AND removed_at IS NULL
       AND id NOT IN (SELECT value FROM json_each(?))`,
    ).run(Date.now(), m.id, JSON.stringify(m.attachments.map((a) => a.id)));
    attachmentsChanged ||= removed.changes > 0;
  }
  if (attachmentsChanged) kinds.push('attachments');
  if (deriveMentions(db, m, authorId, storedTs)) kinds.push('mentions');

  for (const e of customEmojis(m)) {
    writeStatement(db, 'INSERT OR IGNORE INTO emojis (id, name, animated) VALUES (?, ?, ?)').run(e.id, e.name, e.animated ? 1 : 0);
  }

  const content = m.content ?? '';
  const unfurledOnly = m.author?.bot === true;
  const links = extractLinks(!unfurledOnly && URL_CANDIDATE.test(content) ? content : '', m.embeds, unfurledOnly);
  const linkIds: number[] = [];
  const reconcileIds: number[] = [];
  if (links.length) {
    const getLinkId = writeStatement(db, 'SELECT id FROM links WHERE url = ?').pluck();
    const upsertLink = writeStatement(db, UPSERT_LINK);
    const upsertShare = writeStatement(db, UPSERT_SHARE);
    const firstTs = snowflakeToMs(m.id);
    for (const l of links) {
      const previousId = getLinkId.get(l.url) as number | undefined;
      const values = [l.title, l.description, l.thumbnailUrl, l.site];
      const written = upsertLink.get(l.url, l.platform, ...values, m.id, m.channel_id, authorId, firstTs) as
        { id: number; hadShares: number } | undefined;
      const id = written?.id ?? previousId!;
      upsertShare.run(m.id, id, ...values);
      linkIds.push(id);
      // Non-null incoming fields already have evidence. Other fields may need their previous evidence checked.
      if ((previousId !== undefined || written?.hadShares) && values.includes(null)) reconcileIds.push(id);
      if (previousId === undefined) continue;
      insertOnly = false;
      if (options.reportRelatedLinks !== false) {
        const shares = writeStatement(db, RELATED_SHARES).all(id) as { channelId: string; day: string; ids: string }[];
        for (const row of shares) relatedLinks.push({ channelId: row.channelId, day: row.day, messageIds: JSON.parse(row.ids) as string[] });
      }
    }
  }
  // Text and embeds are where links come from: a payload with both says which the message still shares (an edit may drop some).
  // The link rows stay, as other messages and the link history refer to them.
  if (options.priorMedia?.hadLinks !== 0 && typeof m.content === 'string' && Array.isArray(m.embeds)) {
    const removed = writeStatement(db, 'DELETE FROM message_links WHERE message_id = ? AND link_id NOT IN (SELECT value FROM json_each(?)) RETURNING link_id')
      .all(m.id, JSON.stringify(linkIds)) as { link_id: number }[];
    for (const r of removed) reconcileIds.push(r.link_id);
    if (links.length || removed.length) kinds.push('links');
  } else if (links.length) {
    kinds.push('links');
  }
  reconcileLinkMetadata(db, reconcileIds);
  return { kinds, insertOnly, relatedLinks };
}
