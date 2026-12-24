// Privacy mode hides marked servers/channels. Trigger-maintained hidden_ids and hidden_channels are empty when disabled.
import type { PrivacyScope } from '@shared/contract';
import type { PluginDb } from '../plugins/pluginDb';
import type { ArchiveRead } from '../plugins/pluginDb';
import { inListSql, listParam } from './idList';

/** SQL true when channel id `column` is not hidden. Reads the table under the hidden_channels view, which compiles faster. */
export const visibleChannelSql = (column: string): string => `${column} NOT IN (SELECT id FROM hidden_ids WHERE kind = 'channel')`;

/** Which of `channelIds` privacy mode leaves visible: an event about a hidden one reaches no view, phone or plugin. */
export const visibleChannelIds = (db: PluginDb, channelIds: string[]): Set<string> =>
  new Set(db.prepare(`SELECT value FROM json_each(?) WHERE ${visibleChannelSql('value')}`).pluck().all(JSON.stringify(channelIds)) as string[]);

/** Uncorrelated SQL guard evaluates once per statement; hidden-id scans occur per row only when privacy scope is nonempty. */
export const NOTHING_HIDDEN_SQL = 'NOT EXISTS (SELECT 1 FROM hidden_ids)';

/** Whether nothing is hidden, for choosing SQL that runs in the same snapshot; never keep a statement chosen this way. */
export const nothingHidden = (db: PluginDb): boolean => db.prepare(`SELECT ${NOTHING_HIDDEN_SQL}`).pluck().get() === 1;

/** People tied to places by posting, membership or a DM's recipients, with each place's id (`place`) and server (`guild`). */
const PERSON_TIES = `SELECT ca.author_id AS person, ca.channel_id AS place, c.guild_id AS guild FROM channel_authors ca JOIN channels c ON c.id = ca.channel_id
  UNION ALL SELECT user_id, NULL, guild_id FROM members
  UNION ALL SELECT peer_id, id, guild_id FROM channels WHERE peer_id IS NOT NULL
  UNION ALL SELECT r.value, c.id, c.guild_id FROM channels c, json_each(c.recipients) r WHERE c.recipients IS NOT NULL`;

/** 1 for a tie to a hidden place (a hidden channel or server), else 0; a membership has no channel. */
const HIDDEN_TIE = `(IFNULL(place IN (SELECT id FROM hidden_channels), 0) OR IFNULL(guild IN (SELECT id FROM hidden_ids), 0))`;

/** SQL true when person id `column`, one of `asked` (a SELECT of ids), may show: not tied only to hidden places. No tie at all shows. */
export const visiblePersonSql = (column: string, asked: string): string =>
  `(${NOTHING_HIDDEN_SQL} OR ${column} NOT IN (SELECT person FROM (${PERSON_TIES}) WHERE person IN (${asked}) GROUP BY person HAVING MIN(${HIDDEN_TIE}) = 1))`;

/** The fewest digits SNOWFLAKE_ID accepts. A hidden id with fewer turns the shortcut off, never the check. */
const ID_DIGITS = 15;
/** GLOB pattern of text holding a Discord id's worth of digits in a row. */
const DIGIT_RUN = `'*${'[0-9]'.repeat(ID_DIGITS)}*'`;

/** SQL false when no hidden id can be in `text`: all ids have a digit run, it has none. GLOB stops at a NUL and skips BLOBs, unlike instr. */
const mayHoldHiddenIdSql = (text: string): string =>
  `(EXISTS (SELECT 1 FROM hidden_ids WHERE id NOT GLOB ${DIGIT_RUN}) OR CAST(${text} AS TEXT) GLOB ${DIGIT_RUN} OR instr(${text}, char(0)) > 0)`;

/** SQL true when `text` holds a hidden channel or server id (no guard: callers add NOTHING_HIDDEN_SQL). A subquery, so reading `text` doesn't sway the outer query's index. */
const hiddenRefSql = (text: string): string =>
  `(SELECT ${mayHoldHiddenIdSql(text)} AND EXISTS (SELECT 1 FROM hidden_ids h WHERE instr(${text}, h.id) > 0))`;

/** SQL excludes text containing hidden channel/server mentions or Discord channel links. */
export const noHiddenRefSql = (text: string): string => `(${NOTHING_HIDDEN_SQL} OR NOT ${hiddenRefSql(text)})`;

/** SQL true when message alias `m` is in a visible channel and names no hidden one. The guard leads: nothing hidden tests nothing per row. */
export const visibleMessageSql = (m: string): string =>
  `(${NOTHING_HIDDEN_SQL} OR (${visibleChannelSql(`${m}.channel_id`)} AND NOT ${hiddenRefSql(`${m}.content`)}))`;

/** SQL true when a row about message `idColumn` in channel `channelColumn` is visible: its channel is, and the message (when archived) names no hidden id. */
export const visibleMessageRefSql = (channelColumn: string, idColumn: string): string =>
  `(${NOTHING_HIDDEN_SQL} OR (${visibleChannelSql(channelColumn)} AND NOT EXISTS (SELECT 1 FROM messages hm WHERE hm.id = ${idColumn} AND ${hiddenRefSql('hm.content')})))`;

/**
 * SQL true when a reply's copy of message `id` may show: its archived copy (if any) is visible, and Discord's
 * snapshot (`channel`, `text`) is in a visible channel and names no hidden id. A hidden archived copy never falls back to the snapshot.
 */
export const visibleReplySourceSql = (id: string, channel: string, text: string): string =>
  `(NOT EXISTS (SELECT 1 FROM messages rm WHERE rm.id = ${id} AND NOT ${visibleMessageSql('rm')})
  AND ${visibleChannelSql(channel)} AND ${noHiddenRefSql(text)})`;

/** visibleReplySourceSql over parameters @id, @channel and @text. */
export const VISIBLE_REPLY_SOURCE_SQL = visibleReplySourceSql('@id', '@channel', '@text');

/**
 * The read contract for message text: SQL true when text that `visible` judges may go with what the caller selected
 * (`selectionHidden`): privacy mode shows it, or hides the selection too. A read never returns text more hidden than its selection.
 */
const withinScopeSql = (visible: string, selectionHidden: string): string => `(${visible} OR ${selectionHidden})`;

/** withinScopeSql for a selected message `selectedId` (one not archived counts as shown). */
export const withinSelectedScopeSql = (visible: string, selectedId: string): string =>
  withinScopeSql(visible, `EXISTS (SELECT 1 FROM messages sm WHERE sm.id = ${selectedId} AND NOT ${visibleMessageSql('sm')})`);

/** withinScopeSql for a selected channel `channel` (its threads included by the caller). */
export const withinChannelScopeSql = (visible: string, channel: string): string => withinScopeSql(visible, `NOT ${visibleChannelSql(channel)}`);

export function privacyScope(db: PluginDb): PrivacyScope {
  return {
    guildIds: db.prepare('SELECT id FROM hidden_ids WHERE id NOT IN (SELECT id FROM hidden_channels)').pluck().all() as string[],
    channelIds: db.prepare('SELECT id FROM hidden_channels').pluck().all() as string[],
  };
}

/** Stand-ins for hidden names in AI-written text. */
export const REDACTED_CHANNEL = '#private-channel';
export const REDACTED_SERVER = 'a private server';

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches any of `names` as a whole name (not inside a longer word or hyphenated name), with an optional leading '#'. */
function namesPattern(names: string[]): RegExp | null {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!unique.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_-])#?(?:${unique.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_-])`, 'giu');
}

export interface Privacy {
  /** Anything is hidden right now. */
  active: boolean;
  hiddenChannels: ReadonlySet<string>;
  /** Replaces hidden channel and server names in AI-written text; identity while nothing is hidden. */
  redact: (text: string) => string;
}

/** What privacy mode hides right now, for filtering rows built outside SQL. */
export function privacy(db: PluginDb): Privacy {
  const scope = privacyScope(db);
  const names = (table: 'channels' | 'guilds', ids: string[]): string[] =>
    ids.length ? (db.prepare(`SELECT name FROM ${table} WHERE ${inListSql('id')}`).pluck().all(listParam(ids)) as string[]) : [];
  return privacyNames(scope, names('channels', scope.channelIds), names('guilds', scope.guildIds));
}

/** Privacy metadata is read in the same prioritized lane as the served call. */
export async function readPrivacy(read: ArchiveRead): Promise<Privacy> {
  const rows = await read<{ id: string; name: string | null; kind: string }>(`SELECT h.id, c.name, 'channel' AS kind
    FROM hidden_channels h LEFT JOIN channels c ON c.id = h.id
    UNION ALL SELECT h.id, g.name, 'guild' FROM hidden_ids h LEFT JOIN guilds g ON g.id = h.id
    WHERE h.id NOT IN (SELECT id FROM hidden_channels)`);
  const channels = rows.filter((r) => r.kind === 'channel');
  const guilds = rows.filter((r) => r.kind === 'guild');
  const names = (items: typeof rows) => items.flatMap((r) => r.name === null ? [] : [r.name]);
  return privacyNames({ channelIds: channels.map((r) => r.id), guildIds: guilds.map((r) => r.id) }, names(channels), names(guilds));
}

function privacyNames(scope: PrivacyScope, channelNames: string[], guildNames: string[]): Privacy {
  const channels = namesPattern(channelNames);
  const servers = namesPattern(guildNames);
  return {
    active: scope.channelIds.length > 0 || scope.guildIds.length > 0,
    hiddenChannels: new Set(scope.channelIds),
    redact: (text) => {
      const once = channels ? text.replace(channels, REDACTED_CHANNEL) : text;
      return servers ? once.replace(servers, REDACTED_SERVER) : once;
    },
  };
}
