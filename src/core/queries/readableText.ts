// Message text as people read it (mentions as the names Discord shows), so keyword rules match what the owner sees.
import { DISCORD_TOKEN, plainDiscordText } from '@shared/discordText';
import type { Db } from '../db';
import { displayNameSql } from './names';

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
 * `text` (posted in `channelId`) with Discord tokens as words (plainDiscordText): a user mention as `@` and the name
 * Discord shows in that channel, a channel mention as `#name`.
 */
export function readableText(db: Db, channelId: string, text: string): string {
  if (!text.includes('<')) return text;
  const s = prepared(db);
  const users: Record<string, string> = {};
  for (const m of text.matchAll(DISCORD_TOKEN)) {
    const id = m[2];
    if (id && !(id in users)) {
      const name = s.user.get({ id, channel: channelId }) as string | undefined;
      if (name !== undefined) users[id] = name;
    }
  }
  return plainDiscordText(text, { users, channel: (id) => (s.channel.get(id) as string | null | undefined) ?? undefined });
}
