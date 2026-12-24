// Parses Discord inline tokens and plain-text equivalents for notifications/search. Drawable views use InlineMarkdown.
import { MS_PER_S } from './units';

/** The server pages an `<id:page>` token links to, by the name Discord shows. */
const SERVER_PAGE_NAMES: Readonly<Record<string, string>> = {
  customize: 'Channels & Roles',
  browse: 'Browse Channels',
  guide: 'Server Guide',
  'linked-roles': 'Linked Roles',
};

/** Tokens that say their own words: a slash command `</name subcommand:id>` (group 1) and a server page `<id:page>` (group 2), whose linked-roles may name a role. */
export const LABEL_TOKEN = new RegExp(`</([^\\s:<>]+(?: [^\\s:<>]+){0,2}):\\d{15,21}>|<id:(${Object.keys(SERVER_PAGE_NAMES).join('|')})(?::\\d{15,21})?>`);

/** Tokens that name a thing by its id, and timestamps. */
const ID_TOKEN = /<a?:(\w{2,32}):\d{15,21}>|<@!?(\d{15,21})>|<@&\d{15,21}>|<#(\d{15,21})>|<t:(-?\d{1,13})(?::[tTdDfFR])?>/;

/** Parses custom emoji, user/role/channel mentions, timestamps and LABEL_TOKEN. Capture groups identify emoji names, users, channels, Unix seconds, commands and server pages; roles have none. */
export const DISCORD_TOKEN = new RegExp(`${ID_TOKEN.source}|${LABEL_TOKEN.source}`, 'g');

/** Names the plain text uses for mentions: users from the message's own mention list, channels from the caller. */
export interface MentionNames {
  users?: Readonly<Record<string, string>>;
  channel?: (id: string) => string | undefined;
}

/** `text` with each token as words: `:name:`, `@name`, `@role`, `#channel`, a local date and time, `/command`, a server page's name. */
export function plainDiscordText(text: string, names: MentionNames = {}): string {
  return text.replace(DISCORD_TOKEN, (_all, emoji?: string, user?: string, channel?: string, unix?: string, command?: string, page?: string) => {
    if (emoji) return `:${emoji}:`;
    if (user) return `@${names.users?.[user] ?? 'unknown-user'}`;
    if (channel) return `#${names.channel?.(channel) ?? 'unknown-channel'}`;
    if (unix) return new Date(Number(unix) * MS_PER_S).toLocaleString();
    if (command) return `/${command}`;
    if (page) return SERVER_PAGE_NAMES[page]!;
    return '@role';
  });
}

/** What a snippet cut must not split: a Discord token, a masked link `[text](url)`, a bare URL, or an emoji's surrogate pair. */
const WHOLE_SPAN = new RegExp(`${DISCORD_TOKEN.source}|\\[[^\\]\\n]*\\]\\(<?https?://[^\\s)]+>?\\)|https?://[^\\s<]+|[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]`, 'g');

/** Moves snippet cuts to span starts or, with past, span ends, preserving whole renderable tokens, links, URLs and emoji. */
export function cutOutsideTokens(text: string, i: number, past: boolean): number {
  for (const m of text.matchAll(WHOLE_SPAN)) {
    const start = m.index;
    const end = start + m[0].length;
    if (start >= i) break;
    if (i < end) return past ? end : start;
  }
  return i;
}
