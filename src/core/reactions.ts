import { parseRawJson, type Db } from './db';
import { writeStatement } from './writeStatements';

/** A MESSAGE_REACTION_* gateway payload (the fields read here). */
export interface ReactionEvent {
  channel_id: string;
  message_id: string;
  emoji?: { id?: string | null; name?: string | null; animated?: boolean };
  /** Who reacted (ADD and REMOVE). */
  user_id?: string;
  /** A super reaction: counted, but `me` tracks only the owner's normal reaction. */
  burst?: boolean;
}

/** A reaction as REST returns it; `me` is whether the signed-in user added it. */
export interface StoredReaction {
  emoji?: { id?: string | null; name?: string | null; animated?: boolean };
  count?: number;
  me?: boolean;
}

/** Replaces `messageId`'s `own_reactions` rows with the `me: true` entries of `reactions`. */
export function syncOwnReactions(
  db: Db,
  messageId: string,
  channelId: string,
  ts: number,
  reactions: readonly StoredReaction[] | undefined,
  hadPrior = true,
): void {
  const own = (reactions ?? []).filter(
    (r): r is { emoji: { id?: string | null; name: string; animated?: boolean }; me: true } =>
      r.me === true && typeof r.emoji?.name === 'string',
  );
  if (!hadPrior && !own.length) return;
  if (hadPrior) writeStatement(db, 'DELETE FROM own_reactions WHERE message_id = ?').run(messageId);
  if (!own.length) return;
  const insert = writeStatement(
    db,
    'INSERT OR REPLACE INTO own_reactions (message_id, channel_id, emoji_key, emoji_id, emoji_name, animated, ts) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const r of own) {
    const emojiId = r.emoji.id || null;
    insert.run(messageId, channelId, emojiId ?? r.emoji.name, emojiId, r.emoji.name, r.emoji.animated ? 1 : 0, ts);
  }
}

/** Updates reaction counts and owner me state in raw_json and own_reactions. Idempotent owner echoes avoid double counting; returns whether changed. */
export function applyReactionEvent(db: Db, t: string, d: ReactionEvent, selfId: string | null): boolean {
  const row = writeStatement(db, 'SELECT channel_id, ts, raw_json FROM messages WHERE id = ?').get(d.message_id) as
    | { channel_id: string; ts: number; raw_json: string | Buffer | null }
    | undefined;
  const msg = parseRawJson<{ reactions?: StoredReaction[] }>(row?.raw_json ?? null);
  if (!row || !msg) return false;
  const same = (e?: { id?: string | null; name?: string | null }): boolean =>
    Boolean(e && d.emoji && (d.emoji.id ? e.id === d.emoji.id : !e.id && e.name === d.emoji.name));
  let reactions = msg.reactions ?? [];
  let ownChanged = false;
  if (t === 'MESSAGE_REACTION_REMOVE_ALL') {
    ownChanged = reactions.some((r) => r.me === true);
    reactions = [];
  } else if (t === 'MESSAGE_REACTION_REMOVE_EMOJI') {
    ownChanged = reactions.some((r) => r.me === true && same(r.emoji));
    reactions = reactions.filter((r) => !same(r.emoji));
  } else {
    const adding = t === 'MESSAGE_REACTION_ADD';
    const own = selfId !== null && d.user_id === selfId && !d.burst;
    const hit = reactions.find((r) => same(r.emoji));
    if (own && (hit?.me === true) === adding) return false;
    if (hit) {
      hit.count = (hit.count ?? 0) + (adding ? 1 : -1);
      if (own) hit.me = adding;
      ownChanged = own || (hit.me === true && hit.count <= 0);
    } else if (adding && d.emoji) {
      reactions.push({ emoji: { id: d.emoji.id ?? null, name: d.emoji.name ?? null, animated: Boolean(d.emoji.animated) }, count: 1, me: own });
      ownChanged = own;
    }
    reactions = reactions.filter((r) => (r.count ?? 0) > 0);
  }
  msg.reactions = reactions;
  db.transaction(() => {
    writeStatement(db, 'UPDATE messages SET raw_json = ? WHERE id = ?').run(JSON.stringify(msg), d.message_id);
    if (ownChanged) syncOwnReactions(db, d.message_id, row.channel_id, row.ts, reactions, true);
  })();
  return true;
}
