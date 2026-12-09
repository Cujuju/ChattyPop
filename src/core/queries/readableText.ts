// Message text as people read it (mentions as the names Discord shows), so keyword rules match what the owner sees.
import type { Db } from '../db';
import { displayNameSql } from './names';

/** A user mention (group 1) or a channel mention (group 2), as DISCORD_TOKEN in @shared/discordText reads them. */
const MENTION_TOKEN = /<@!?(\d{15,21})>|<#(\d{15,21})>/g;

interface NameStatements {
  user: ReturnType<Db['prepare']>;
  channel: ReturnType<Db['prepare']>;
}
const statements = new WeakMap<Db, NameStatements>();

function prepared(db: Db): NameStatements {
  let s = statements.get(db);
  if (!s) {
    s = {
      user: db.prepare(`SELECT ${displayNameSql('u.id', '@channel')} AS name FROM users u WHERE u.id = @id`).pluck(),
      channel: db.prepare('SELECT name FROM channels WHERE id = ?').pluck(),
    };
    statements.set(db, s);
  }
  return s;
}

/**
 * `text` (posted in `channelId`) with each user mention as `@` and the name Discord shows in that channel, and each
 * channel mention as `#name`. Other tokens (roles, emoji, timestamps) and mentions of unknown ids stay as written.
 */
export function readableText(db: Db, channelId: string, text: string): string {
  if (!text.includes('<')) return text;
  const s = prepared(db);
  return text.replace(MENTION_TOKEN, (token, userId: string | undefined, mentionedChannelId: string) => {
    const name = (userId ? s.user.get({ id: userId, channel: channelId }) : s.channel.get(mentionedChannelId)) as string | null | undefined;
    if (!name) return token;
    return userId ? `@${name}` : `#${name}`;
  });
}
