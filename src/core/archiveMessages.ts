import { MESSAGE_FLAG } from '@shared/components';
import type { IngestResult } from '@shared/contract';
import { changedMessages, type NoteArchiveChange } from '@shared/archiveChanges';
import { compareSnowflakes, snowflakeToMs, type RawMessage, type RawMessageUpdate, type RawMember, type RawUser } from '@shared/discord';
import { parseRawJson, rawJsonText, type Db } from './db';
import { messageChangeKinds, utcDay } from './archiveChangeSource';
import { deriveMessage } from './derive/deriveMessage';
import { queueConversationLinks, queueMessageRelink } from './conversations/store';
import { mergeFullPayload, olderVersion } from './messageVersion';
import { guildOf, putMember, sameAuthorIdentity, upsertUser, type UserMergeMode } from './people';
import { addedTextArrival, textMessage, textedLinkCount } from './queries/messageText';
import { ARRIVAL, type Arrival, type Arrived, type TextMessage } from './arrival';
import { syncOwnReactions, type StoredReaction } from './reactions';
import { writeStatement } from './writeStatements';

interface StoredMessage {
  content: string;
  ts: number;
  edited_ts: number | null;
  raw_json: string | Buffer | null;
  pruned_at: number | null;
}

interface InsertedMessage {
  seq: number;
  hadAttachments: number;
  hadLinks: number;
}

/** Message writes, derived media and precise notifications share one mutation boundary. */
export class ArchiveMessages {
  constructor(
    private readonly db: Db,
    private readonly optedIn: (channelId: string) => boolean,
    private readonly onText: ((m: TextMessage, arrived: Arrived) => void) | undefined,
    private readonly onLinkedText: ((m: TextMessage, arrived: Arrived) => void) | undefined,
    private readonly onShown: ((messageId: string) => void) | undefined,
    private readonly onChange: NoteArchiveChange,
  ) {}

  /**
   * Inserts messages and retains changed text as revisions; a copy older than the stored edit changes nothing, and a
   * current one refreshes the stored payload. Arrival source remains the first source; only gateway arrivals can be live.
   */
  ingestMessages(messages: RawMessage[], via: Arrival): IngestResult {
    const changes: Parameters<NoteArchiveChange>[] = [];
    const result: IngestResult = { inserted: 0, edited: 0, skipped: 0 };
    const getMsg = writeStatement(this.db, 'SELECT content, ts, edited_ts, raw_json, pruned_at FROM messages WHERE id = ?');
    // Check existing media separately, since the legacy tables have no foreign keys.
    const insert = writeStatement(this.db, `INSERT INTO messages
      (id, channel_id, author_id, ts, edited_ts, content, raw_json, arrived_via, ephemeral) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING seq,
        EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = messages.id AND a.removed_at IS NULL) AS hadAttachments,
        EXISTS (SELECT 1 FROM message_links ml WHERE ml.message_id = messages.id) AS hadLinks`);
    const getNewest = writeStatement(this.db, 'SELECT id FROM messages WHERE channel_id = ? ORDER BY ts DESC, id DESC LIMIT 1').pluck();
    const refresh = writeStatement(this.db, 'UPDATE messages SET edited_ts = ?, raw_json = ? WHERE id = ?');
    const now = Date.now();
    const insertedRanges = new Map<string, { newestBefore: string | undefined; from: number; until: number }>();
    const mentionMode = via === ARRIVAL.gateway ? 'merge' : 'keep';
    // Synchronous callbacks can re-enter the archive and update identities.
    const authors = messages.length > 1 && !this.onText && !this.onLinkedText && !this.onShown ? new Map<string, RawUser>() : undefined;
    const mergedMentionAuthors = mentionMode === 'merge' ? authors : undefined;
    const totalChanges = this.onLinkedText && writeStatement(this.db, 'SELECT total_changes()').pluck().safeIntegers();
    this.db.transaction(() => {
      for (const m of messages) {
        if (!this.optedIn(m.channel_id)) {
          result.skipped++;
          continue;
        }
        const author = m.author;
        const previousAuthor = authors?.get(author.id);
        if (!previousAuthor || !author.username || !sameAuthorIdentity(previousAuthor, author)) {
          upsertUser(this.db, author);
          authors?.set(author.id, author);
        }
        const member = m.member && typeof m.member === 'object' ? m.member as RawMember : undefined;
        const guildId = member || m.mentions?.some((user) => user.member) ? guildOf(this.db, m.channel_id) : null;
        const seenAt = snowflakeToMs(m.id);
        if (member) putMember(this.db, guildId, m.author.id, member, seenAt);
        this.ingestMentions(m.mentions, guildId, seenAt, mentionMode, mergedMentionAuthors);
        const existing = getMsg.get(m.id) as StoredMessage | undefined;
        // Retention removed this text on purpose; a re-fetch or edit must not bring it back.
        if (existing?.pruned_at) continue;
        const editedTs = m.edited_timestamp ? Date.parse(m.edited_timestamp) : null;
        // Fetched before an edit the archive already holds (a history page delivered late).
        if (existing && olderVersion(editedTs, existing.edited_ts)) continue;
        const changed = !existing || existing.content !== m.content;
        const texted = !changed && this.onLinkedText ? textedLinkCount(this.db, m.id) : undefined;
        let before: object | null = null;
        let payloadChanged = true;
        let appendOnly = false;
        let inserted: InsertedMessage | undefined;
        if (!existing) {
          const range = insertedRanges.get(m.channel_id);
          const newest = range ? range.newestBefore : getNewest.get(m.channel_id) as string | undefined;
          appendOnly = !newest || compareSnowflakes(m.id, newest) > 0;
          const ephemeral = typeof m.flags === 'number' && (m.flags & MESSAGE_FLAG.ephemeral) !== 0 ? 1 : 0;
          inserted = insert.get(m.id, m.channel_id, m.author.id, seenAt, editedTs, m.content, JSON.stringify(m), via, ephemeral) as InsertedMessage;
          if (range) {
            range.from = Math.min(range.from, seenAt);
            range.until = Math.max(range.until, seenAt);
          } else insertedRanges.set(m.channel_id, { newestBefore: newest, from: seenAt, until: seenAt });
          result.inserted++;
        } else {
          const storedJson = rawJsonText(existing.raw_json);
          if (!changed && editedTs === existing.edited_ts && JSON.stringify(m) === storedJson) {
            payloadChanged = false;
          } else {
            before = parseRawJson<object>(storedJson);
            const raw = JSON.stringify(mergeFullPayload(before, m));
            payloadChanged = raw !== storedJson || editedTs !== existing.edited_ts;
            if (changed) {
              this.reviseContent(m.id, existing, m.content, editedTs, raw, now);
              result.edited++;
            } else if (payloadChanged) refresh.run(editedTs, raw, m.id); // unchanged rows keep their compression
          }
        }
        const writesBefore = !payloadChanged && texted !== undefined ? totalChanges?.get() : undefined;
        // Derived first: matching reads the message's attachments and links.
        const derived = deriveMessage(this.db, m, m.author.id, {
          storedTs: existing?.ts ?? seenAt, priorMedia: inserted, reportRelatedLinks: payloadChanged,
        });
        if (payloadChanged) {
          syncOwnReactions(this.db, m.id, m.channel_id, existing?.ts ?? seenAt, (m as { reactions?: StoredReaction[] }).reactions, Boolean(existing));
          const kinds = messageChangeKinds(before, m, derived.kinds);
          const live = via === ARRIVAL.gateway;
          changes.push([changedMessages(m.channel_id, [m.id]), kinds, { insertOnly: appendOnly && derived.insertOnly, seq: inserted?.seq, day: utcDay(seenAt), ...(live ? { live: true } : {}) }]);
          if (kinds.includes('links')) derived.relatedLinks.forEach(({ channelId, day, messageIds }) => changes.push([changedMessages(channelId, messageIds), ['links'], { day }]));
        }
        // Before matching: image text still to come is pending when rules look.
        this.onShown?.(m.id);
        if (changed) this.onText?.(this.stored(m.id), { via, at: now, edit: !!existing });
        else if (texted !== undefined && (writesBefore === undefined || totalChanges?.get() !== writesBefore)) {
          this.noteLinkedText(m.id, texted, now);
        }
      }
      // The conversation linker starts after this synchronous transaction.
      for (const [channelId, { from, until }] of insertedRanges) queueConversationLinks(this.db, channelId, from, until);
    })();
    changes.filter(([, kinds]) => kinds.length).forEach((c) => this.onChange(...c));
    return result;
  }

  /** Applies a partial MESSAGE_UPDATE (a gateway event): content changes become revisions; other fields merge into raw_json. */
  applyUpdate(u: RawMessageUpdate): void {
    if (!this.optedIn(u.channel_id)) return;
    const row = writeStatement(this.db, 'SELECT author_id, content, ts, edited_ts, raw_json, pruned_at FROM messages WHERE id = ?')
      .get(u.id) as (StoredMessage & { author_id: string }) | undefined;
    if (!row) {
      if (u.author && typeof u.content === 'string' && u.timestamp) this.ingestMessages([u as RawMessage], ARRIVAL.gateway);
      return;
    }
    let kinds: ReturnType<typeof deriveMessage> | undefined;
    this.db.transaction(() => {
      // Identity facts survive pruning; one update commits its author and every mention together.
      if (u.author) upsertUser(this.db, u.author);
      if (u.mentions?.length) {
        const guildId = u.mentions.some((user) => user.member) ? guildOf(this.db, u.channel_id) : null;
        this.ingestMentions(u.mentions, guildId, snowflakeToMs(u.id));
      }
      if (row.pruned_at) return;
      // A copy that names its version (null: unedited) and predates the stored edit is stale; one without it is a partial update.
      if (u.edited_timestamp !== undefined && olderVersion(u.edited_timestamp ? Date.parse(u.edited_timestamp) : null, row.edited_ts)) return;
      const mergedObj = { ...(parseRawJson<object>(row.raw_json) ?? {}), ...u };
      const merged = JSON.stringify(mergedObj);
      const editedTs = u.edited_timestamp ? Date.parse(u.edited_timestamp) : row.edited_ts;
      const edited = typeof u.content === 'string' && u.content !== row.content ? u.content : null;
      const texted = edited === null && this.onLinkedText ? textedLinkCount(this.db, u.id) : undefined;
      if (edited !== null) this.reviseContent(u.id, row, edited, editedTs, merged, Date.now());
      // Same text: the version still advances, so a snapshot older than this update stays stale.
      else writeStatement(this.db, 'UPDATE messages SET edited_ts = ?, raw_json = ? WHERE id = ?').run(editedTs, merged, u.id);
      kinds = deriveMessage(this.db, mergedObj, row.author_id, { storedTs: row.ts }); // before matching, which reads attachments and links
      if ('reactions' in u) syncOwnReactions(this.db, u.id, u.channel_id, row.ts, (mergedObj as { reactions?: StoredReaction[] }).reactions, true);
      this.onShown?.(u.id);
      if (edited !== null) this.onText?.(this.stored(u.id), { via: ARRIVAL.gateway, at: Date.now(), edit: true });
      else if (texted !== undefined) this.noteLinkedText(u.id, texted, Date.now());
    })();
    if (kinds) {
      const before = parseRawJson<object>(row.raw_json) ?? {};
      const changed = messageChangeKinds(before, { ...before, ...u }, kinds.kinds);
      if (changed.length) this.onChange(changedMessages(u.channel_id, [u.id]), changed, { day: utcDay(snowflakeToMs(u.id)), live: true });
      if (changed.includes('links')) kinds.relatedLinks.forEach(({ channelId, day, messageIds }) => this.onChange(changedMessages(channelId, messageIds), ['links'], { day }));
    }
  }

  /** A message just written, as matching reads it. */
  private stored(id: string): TextMessage {
    const m = textMessage(this.db, id);
    if (!m) throw new Error(`Message ${id} was not stored.`);
    return m;
  }

  /** After a re-derive that left a message's own text alone: passes it on when more of its links now have text than `texted`. */
  private noteLinkedText(id: string, texted: number, at: number): void {
    if (this.onLinkedText && textedLinkCount(this.db, id) > texted) {
      this.onLinkedText(this.stored(id), addedTextArrival(this.db, id, at));
    }
  }

  /** Only called for opted-in messages. A mention alone never proves server membership. */
  private ingestMentions(
    mentions: RawMessage['mentions'], guildId: string | null, seenAt: number, mode: UserMergeMode = 'merge',
    authors?: Map<string, RawUser>,
  ): void {
    for (const user of mentions ?? []) {
      upsertUser(this.db, user, mode);
      authors?.delete(user.id);
      if (user.member) putMember(this.db, guildId, user.id, user.member, seenAt);
    }
  }

  /** Keeps the prior text as a revision. seen_at, its key, rises per message: edits within one millisecond each get their own. */
  private reviseContent(
    id: string,
    prior: { content: string; edited_ts: number | null },
    content: string,
    editedTs: number | null,
    raw: string,
    now: number,
  ): void {
    writeStatement(this.db, `INSERT INTO message_revisions (message_id, seen_at, edited_ts, content)
      VALUES (@id, MAX(@now, COALESCE((SELECT MAX(seen_at) + 1 FROM message_revisions WHERE message_id = @id), @now)), @editedTs, @content)`)
      .run({ id, now, editedTs: prior.edited_ts, content: prior.content });
    writeStatement(this.db, 'UPDATE messages SET content = ?, edited_ts = ?, raw_json = ? WHERE id = ?').run(content, editedTs, raw, id);
    queueMessageRelink(this.db, id);
  }
}
