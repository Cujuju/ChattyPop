import type { DirectoryChannel, DirectoryGuild } from '@shared/contract';
import { DM_CHANNEL_TYPE, DM_CHANNEL_TYPES, DM_GROUP_NAME, DM_GUILD_ID, byDmActivity } from '@shared/discord';
import type { TextTier } from '@shared/settings';
import { LOCAL_ONLY_IDS_SQL } from '../channelPolicy';
import type { Db } from '../db';
import { NOTABLE_QUERY, NOTABLE_SUBJECT } from '../jev/notable';
import { storedMatchSql, type SqlPart } from '../jev/queries';
import { dmBlocks, ownPrivateChannelSql } from './dmDirectory';
import { unreadParams, unreadSql } from './readMarks';
import { visibleChannelSql } from './privacy';

/** Lists privacy-visible channels with Archive/Discord unread counts and Discord mention counts. Owned DMs sort by activity and include roster/display metadata. */
export const directoryMatch = () => storedMatchSql(NOTABLE_QUERY, 'j', 'notable_');

export function directory(
  db: Db,
  unseenSince: number,
  selfId: string | null = null,
  readerId: string | null = selfId,
  notable: SqlPart | null = directoryMatch(),
  channelId?: string,
): DirectoryGuild[] {
  const scope = channelId === undefined ? {} : { channelId };
  const guilds = db
    .prepare(`SELECT id, name, icon, hide_in_privacy AS hideInPrivacy FROM guilds LEFT JOIN guild_order o ON o.guild_id = guilds.id
       WHERE id NOT IN (SELECT id FROM hidden_ids)
         ${channelId === undefined ? '' : 'AND id = (SELECT guild_id FROM channels WHERE id = @channelId)'}
       ORDER BY id != @dms, o.position IS NULL, o.position, name COLLATE NOCASE`)
    .all({ dms: DM_GUILD_ID, ...scope }) as {
    id: string;
    name: string;
    icon: string | null;
    hideInPrivacy: number;
  }[];
  // Skip the notable join when badges are disabled or no stored judgment matches the current condition.
  const hasNotable = notable !== null
    && db.prepare(`SELECT 1 FROM jev_judgments j WHERE j.subject = @notable AND ${notable.sql} LIMIT 1`)
      .get({ notable: NOTABLE_SUBJECT, ...notable.params }) !== undefined;
  // Combine newCount and notableCount in one unread-message pass when notable judgments exist; PRIMARY KEY (message_id, subject) bounds the join to 0..1 rows.
  const unreadSelect = hasNotable
    ? `(SELECT COUNT(*) || ':' || COUNT(j.message_id) FROM messages m
        LEFT JOIN jev_judgments j ON j.subject = @notable AND j.message_id = m.id AND ${notable!.sql}
        WHERE m.channel_id = c.id AND ${unreadSql('m', 'c', 'rs')}) AS unreadCounts`
    : `(SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND ${unreadSql('m', 'c', 'rs')}) AS newCount,
       0 AS notableCount`;
  const channels = db
    .prepare(
      `SELECT c.id, c.guild_id AS guildId, c.name, c.kind, c.parent_id AS parentId, c.opted_in AS optedIn,
              COALESCE((SELECT SUM(ca.messages) FROM channel_authors ca WHERE ca.channel_id = c.id), 0) AS messageCount,
              ${unreadSelect},
              COALESCE((SELECT mention_count FROM read_states r WHERE r.channel_id = c.id), 0) AS mentionCount,
              (SELECT MAX(ts) FROM messages m WHERE m.channel_id = c.id) AS lastTs,
              c.id IN (${LOCAL_ONLY_IDS_SQL}) AS localAiOnly, c.text_tier AS textTier, c.hide_in_privacy AS hideInPrivacy,
              c.icon, peer.id AS peerId, peer.avatar AS peerAvatar
       FROM channels c
       LEFT JOIN read_states rs ON rs.channel_id = c.id
       -- CASE limits fallback peer lookups to one-to-one DMs without stored peers/rosters, avoiding per-channel joins.
       --
       LEFT JOIN users peer ON peer.id = COALESCE(c.peer_id, CASE WHEN c.kind = @dm AND c.recipients IS NULL AND @self != '' THEN (SELECT m.author_id FROM messages m
         WHERE m.channel_id = c.id AND m.author_id != @self ORDER BY m.ts DESC LIMIT 1) END)
       WHERE ${channelId === undefined ? '' : 'c.id = @channelId AND'} ${visibleChannelSql('c.id')} AND ${ownPrivateChannelSql('c')} ORDER BY c.position, c.name`,
    )
    .all({
      ...scope,
      unseen: unseenSince,
      dm: DM_CHANNEL_TYPE,
      self: selfId ?? '',
      reader: readerId ?? '',
      ...(hasNotable ? { notable: NOTABLE_SUBJECT, ...notable!.params } : {}),
      ...unreadParams(db),
    }) as {
    id: string;
    guildId: string;
    name: string;
    kind: number;
    parentId: string | null;
    optedIn: number;
    messageCount: number;
    newCount?: number;
    notableCount?: number;
    unreadCounts?: string;
    mentionCount: number;
    lastTs: number | null;
    localAiOnly: number;
    textTier: TextTier | null;
    hideInPrivacy: number;
    icon: string | null;
    peerId: string | null;
    peerAvatar: string | null;
  }[];
  const dms = dmBlocks(db, channels.filter((c) => DM_CHANNEL_TYPES.has(c.kind)).map((c) => c.id));
  // Direct messages first, and always present so they can be browsed before any are stored.
  const dm = guilds.find((g) => g.id === DM_GUILD_ID) ?? { id: DM_GUILD_ID, name: DM_GROUP_NAME, icon: null, hideInPrivacy: 0 };
  return [dm, ...guilds.filter((g) => g.id !== DM_GUILD_ID)].map((g) => {
    const listed = channels
      .filter((c) => c.guildId === g.id)
      .map(({ peerId, peerAvatar, unreadCounts, newCount, notableCount, ...c }): DirectoryChannel => {
        const block = dms.get(c.id);
        let parsedNew = newCount ?? 0;
        let parsedNotable = notableCount ?? 0;
        if (unreadCounts !== undefined) {
          const sep = unreadCounts.indexOf(':');
          parsedNew = Number(unreadCounts.slice(0, sep));
          parsedNotable = Number(unreadCounts.slice(sep + 1));
        }
        return {
          ...c,
          newCount: parsedNew,
          notableCount: parsedNotable,
          optedIn: c.optedIn === 1,
          localAiOnly: c.localAiOnly === 1,
          hideInPrivacy: c.hideInPrivacy === 1,
          peer: peerId ? { id: peerId, avatar: peerAvatar } : null,
          ...(block ? { dm: block } : {}),
        };
      });
    return { ...g, hideInPrivacy: g.hideInPrivacy === 1, channels: g.id === DM_GUILD_ID ? listed.sort(byDmActivity) : listed };
  });
}
