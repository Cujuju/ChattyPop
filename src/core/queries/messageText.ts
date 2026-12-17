// Host message text.
import type { Db } from '../db';
import { ARRIVAL, type Arrival, type Arrived, type TextMessage } from '../arrival';
import { writeStatement } from '../writeStatements';
import { payloadSql } from './messageContent';
import { noHiddenRefSql, visibleMessageSql } from './privacy';
import { linkMetadataFieldSql } from './linkMetadata';

/** SQL combines message content and ordered derived text for AI. Omits markers to avoid accidental pattern matches; m aliases messages. */
export const MESSAGE_TEXT_SQL = `COALESCE((SELECT group_concat(part, char(10)) FROM (
                                    SELECT 0 AS k, m.content AS part WHERE m.content != ''
                                    UNION ALL SELECT d.ord, d.text FROM derived_texts d WHERE d.message_id = m.id AND d.text != '' ORDER BY k)), '')`;

/** SQL chooses plugin link text before Discord preview title/description. Returns null if neither exists; l aliases links. */
export const pluginLinkTextSql = (l: string): string => `(SELECT t.text FROM link_texts t WHERE t.url = ${l}.url AND t.text != '' ORDER BY t.rowid LIMIT 1)`;

/** Raw index input; search checks supplying shares before returning any hit or snippet. */
export const rawLinkTextSql = (l: string): string => `COALESCE(
  ${pluginLinkTextSql(l)},
  NULLIF(trim(COALESCE(${l}.title, '') || char(10) || COALESCE(${l}.description, ''), char(10) || ' '), ''))`;

/** Scoped preview fallback; a message never borrows another channel's embed text. */
export const linkTextSql = (l: string, scope: string): string => `COALESCE(
  ${pluginLinkTextSql(l)},
  NULLIF(trim(COALESCE(${linkMetadataFieldSql(l, 'title', scope)}, '') || char(10) || COALESCE(${linkMetadataFieldSql(l, 'description', scope)}, ''), char(10) || ' '), ''))`;

/** Each link of message `messageId` (an SQL expression) with its text (linkTextSql). */
const linkTextsSql = (messageId: string): string => `SELECT ml.link_id AS k, ${linkTextSql('l', `s.id = ${messageId}`)} AS text
                        FROM message_links ml JOIN links l ON l.id = ml.link_id
                        WHERE ml.message_id = ${messageId}`;

/** SQL for the text of the posts and pages message `m` links to, one link per line; '' when none has any. */
export const LINKED_TEXT_SQL = `COALESCE((SELECT group_concat(text, char(10)) FROM (${linkTextsSql('m.id')} ORDER BY k)), '')`;

// Read the actual card on this message, including bot embeds with no URL. Only textual fields belong to the post.
const CARD_TEXT_SQL = `SELECT concat_ws(char(10),
    e.value ->> '$.author.name', e.value ->> '$.title', e.value ->> '$.description',
    (SELECT group_concat(concat_ws(char(10), f.value ->> '$.name', f.value ->> '$.value'), char(10))
       FROM json_each(e.value, '$.fields') f WHERE f.type = 'object'),
    e.value ->> '$.footer.text') AS part
  FROM json_each(${payloadSql()}, '$.embeds') e
  WHERE e.type = 'object' AND COALESCE(e.value ->> '$.type', 'rich') != 'poll_result'
  ORDER BY e.key`;

/** Cards and fetched posts for rules. Fall back to the scoped link metadata when the payload is unavailable. */
export const RULE_LINKED_TEXT_SQL = `CASE WHEN ${visibleMessageSql('m')} THEN COALESCE((
  SELECT group_concat(part, char(10)) FROM (
    SELECT part FROM (${CARD_TEXT_SQL})
    UNION ALL
    SELECT part FROM (
      SELECT CASE WHEN m.raw_json IS NULL THEN ${linkTextSql('l', 's.id = m.id')} ELSE ${pluginLinkTextSql('l')} END AS part
      FROM message_links ml JOIN links l ON l.id = ml.link_id WHERE ml.message_id = m.id ORDER BY ml.link_id
    )
  ) WHERE trim(part) != '' AND ${noHiddenRefSql('part')}
), '') ELSE '' END`;

export const HAS_RULE_TEXT_SQL = `(${MESSAGE_TEXT_SQL} != '' OR ${RULE_LINKED_TEXT_SQL} != '')`;

const MESSAGE_ID_COLUMNS = 'm.id, m.channel_id AS channelId, m.author_id AS authorId, m.ts';

/** A message's own columns (a PluginMessage) for messages alias `m`, without what it links to. */
export const MESSAGE_ROW_COLUMNS = `${MESSAGE_ID_COLUMNS}, ${MESSAGE_TEXT_SQL} AS content`;

/** Columns of a TextMessage for messages alias `m`: SELECT them, then FROM messages m. */
export const TEXT_MESSAGE_COLUMNS = `${MESSAGE_ROW_COLUMNS}, ${RULE_LINKED_TEXT_SQL} AS linked`;

/** One stored message with its full text; undefined when not archived. */
export function textMessage(db: Db, messageId: string): TextMessage | undefined {
  return writeStatement(db, `SELECT ${TEXT_MESSAGE_COLUMNS} FROM messages m WHERE m.id = ?`).get(messageId) as TextMessage | undefined;
}

/** Compare the text itself: a title can gain a description without gaining another link. */
export function ruleLinkedText(db: Db, messageId: string): string {
  return writeStatement(db, `SELECT ${RULE_LINKED_TEXT_SQL} FROM messages m WHERE m.id = ?`).pluck().get(messageId) as string;
}

/** Added derived/link text retains original arrival source with supplied timestamp. Legacy messages count as fetched, never live. */
export function addedTextArrival(db: Db, messageId: string, at: number): Arrived {
  const via = db.prepare('SELECT arrived_via FROM messages WHERE id = ?').pluck().get(messageId) as Arrival | null | undefined;
  return { via: via ?? ARRIVAL.sync, at, edit: false };
}

/** A requested message count as asked for: at least 1, at most max. */
export const clampCount = (n: number, max: number): number => Math.min(Math.max(1, Math.round(n)), max);

/** Throws unless `fromTs` is before `toTs` (NaN fails too). */
export function assertRange(fromTs: number, toTs: number): void {
  if (!(fromTs < toTs)) throw new Error('Pick a start before the end.');
}
