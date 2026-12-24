import type { AuthorStyle } from '@shared/contract';
import { parseJson } from '@shared/messageExtras';
import type { Db } from '../db';
import { inListSql, listParam } from './idList';
import { storedJsonSql } from './storedJson';

/** SQL name fallback: server nickname, display name, username, id. Caller joins users u for userId; channelId supplies server context. */
export const displayNameSql = (userId: string, channelId: string): string =>
  `COALESCE((SELECT mem.nick FROM members mem JOIN channels mc ON mc.guild_id = mem.guild_id WHERE mc.id = ${channelId} AND mem.user_id = ${userId}), u.global_name, u.username, ${userId})`;

/** The server feature (Enhanced Role Styles, a boost perk) under which Discord draws a role's gradient. */
const ENHANCED_ROLE_COLORS = 'ENHANCED_ROLE_COLORS';

/** One value from the member's highest role (in the channel's server) matching `where`; roles are `r`. */
const topRoleSql = (userId: string, channelId: string, value: string, where: string): string =>
  `(SELECT ${value} FROM members mem JOIN channels mc ON mc.guild_id = mem.guild_id JOIN json_each(mem.roles) j JOIN roles r ON r.id = j.value
    WHERE mc.id = ${channelId} AND mem.user_id = ${userId} AND ${where} ORDER BY r.position DESC, r.id LIMIT 1)`;

/** 0xRRGGBB of the person's highest coloured role in the channel's server; NULL for none. The query needn't join users. */
export const roleColorSql = (userId: string, channelId: string): string => topRoleSql(userId, channelId, 'r.color', 'r.color != 0');

/** Selects highest colored role’s primary/secondary/tertiary colors and server gradient eligibility. nameStyle.ts decodes them. */
export const roleStyleSql = (userId: string, channelId: string): string =>
  `${topRoleSql(userId, channelId, `json_array(r.color, ${storedJsonSql('r.raw_json', '$.colors.secondary_color')}, ${storedJsonSql('r.raw_json', '$.colors.tertiary_color')})`, 'r.color != 0')} AS roleColorsJson,
   EXISTS (SELECT 1 FROM channels gc JOIN guilds g ON g.id = gc.guild_id JOIN json_each(g.features) f
           WHERE gc.id = ${channelId} AND f.value = '${ENHANCED_ROLE_COLORS}') AS enhancedRoles`;

/**
 * What Discord draws with a person's name in a server (AuthorStyle), as columns roleStyleSql's, roleIconJson,
 * tagGuildId, tag, tagBadge, nameStyle and decoration. The query must join `users u`.
 */
export const authorStyleSql = (userId: string, channelId: string): string =>
  `${roleStyleSql(userId, channelId)},
   u.name_style AS nameStyle, u.decoration,
   ${topRoleSql(userId, channelId, "json_object('roleId', r.id, 'name', r.name, 'icon', r.icon, 'emoji', r.unicode_emoji)", '(r.icon IS NOT NULL OR r.unicode_emoji IS NOT NULL)')} AS roleIconJson,
   u.tag_guild_id AS tagGuildId, u.tag, u.tag_badge AS tagBadge`;

/** SQL name fallback without server context: display name, username, id. Caller joins users u for userId. */
export const plainNameSql = (userId: string): string => `COALESCE(u.global_name, u.username, ${userId})`;

/** Resolved per-(guild, author) server nickname, role colour/gradient, and top role icon. */
export interface MemberStyle {
  nick: string | null;
  color: number | null;
  gradient: number[] | null;
  roleIcon: AuthorStyle['roleIcon'];
}

const EMPTY_MEMBER_STYLE: MemberStyle = { nick: null, color: null, gradient: null, roleIcon: null };

interface RoleRow {
  id: string;
  guildId: string;
  name: string;
  position: number;
  color: number;
  icon: string | null;
  unicodeEmoji: string | null;
  rawJson: string;
  extraColors?: { secondary: number | null; tertiary: number | null };
}

const isHigherRole = (candidate: RoleRow, current: RoleRow | null): boolean =>
  current === null || candidate.position > current.position || (candidate.position === current.position && candidate.id < current.id);

function extraRoleColors(role: RoleRow): { secondary: number | null; tertiary: number | null } {
  if (role.extraColors) return role.extraColors;
  const parsed = parseJson(role.rawJson) as { colors?: { secondary_color?: unknown; tertiary_color?: unknown } } | null;
  const colors = parsed && typeof parsed === 'object' && parsed.colors && typeof parsed.colors === 'object' ? parsed.colors : null;
  role.extraColors = {
    secondary: typeof colors?.secondary_color === 'number' ? colors.secondary_color : null,
    tertiary: typeof colors?.tertiary_color === 'number' ? colors.tertiary_color : null,
  };
  return role.extraColors;
}

/**
 * Bulk-resolves nicknames, role colors/gradients, and role icons for distinct (channelId, authorId) pairs,
 * matching displayNameSql + authorStyleSql + roleColors without per-row correlated SQL subqueries.
 */
export function resolveAuthorStyles(
  db: Db,
  pairs: readonly { channelId: string; authorId: string }[],
): (channelId: string, authorId: string) => MemberStyle {
  if (!pairs.length) return () => EMPTY_MEMBER_STYLE;
  const channelIds = [...new Set(pairs.map((p) => p.channelId))];
  const channelRows = db
    .prepare(`SELECT c.id AS channelId, c.guild_id AS guildId, g.features FROM channels c LEFT JOIN guilds g ON g.id = c.guild_id WHERE ${inListSql('c.id')}`)
    .all(listParam(channelIds)) as { channelId: string; guildId: string | null; features: string | null }[];

  const channelGuild = new Map<string, string | null>();
  const guildEnhanced = new Map<string, boolean>();
  for (const row of channelRows) {
    channelGuild.set(row.channelId, row.guildId);
    if (row.guildId !== null && !guildEnhanced.has(row.guildId)) {
      const features = parseJson(row.features);
      guildEnhanced.set(row.guildId, Array.isArray(features) && features.includes(ENHANCED_ROLE_COLORS));
    }
  }

  const guildAuthors = new Map<string, Set<string>>();
  for (const { channelId, authorId } of pairs) {
    const guildId = channelGuild.get(channelId);
    if (!guildId) continue;
    let authors = guildAuthors.get(guildId);
    if (!authors) { authors = new Set(); guildAuthors.set(guildId, authors); }
    authors.add(authorId);
  }
  if (!guildAuthors.size) return () => EMPTY_MEMBER_STYLE;

  const rolesByGuild = new Map<string, Map<string, RoleRow>>();
  const roleRows = db
    .prepare(
      `SELECT id, guild_id AS guildId, name, position, color, icon, unicode_emoji AS unicodeEmoji, raw_json AS rawJson
       FROM roles WHERE ${inListSql('guild_id')}`,
    )
    .all(listParam([...guildAuthors.keys()])) as RoleRow[];
  for (const role of roleRows) {
    let map = rolesByGuild.get(role.guildId);
    if (!map) { map = new Map(); rolesByGuild.set(role.guildId, map); }
    map.set(role.id, role);
  }

  const memberStmt = db.prepare(`SELECT user_id AS userId, nick, roles FROM members WHERE guild_id = ? AND ${inListSql('user_id')}`);
  const stylesByGuild = new Map<string, Map<string, MemberStyle>>();
  for (const [guildId, authors] of guildAuthors) {
    const enhanced = guildEnhanced.get(guildId) === true;
    const roles = rolesByGuild.get(guildId);
    const guildStyles = new Map<string, MemberStyle>();
    const members = memberStmt.all(guildId, listParam([...authors])) as { userId: string; nick: string | null; roles: string | null }[];
    for (const member of members) {
      let topColored: RoleRow | null = null;
      let topIcon: RoleRow | null = null;
      if (roles && member.roles) {
        const parsedRoles = parseJson(member.roles);
        if (Array.isArray(parsedRoles)) {
          for (const roleId of parsedRoles) {
            if (typeof roleId !== 'string') continue;
            const role = roles.get(roleId);
            if (!role) continue;
            if (role.color !== 0 && isHigherRole(role, topColored)) topColored = role;
            if ((role.icon !== null || role.unicodeEmoji !== null) && isHigherRole(role, topIcon)) topIcon = role;
          }
        }
      }
      let color: number | null = null;
      let gradient: number[] | null = null;
      if (topColored) {
        color = topColored.color;
        if (enhanced) {
          const { secondary, tertiary } = extraRoleColors(topColored);
          if (secondary != null) gradient = tertiary != null ? [color, secondary, tertiary] : [color, secondary];
        }
      }
      const roleIcon = topIcon ? { roleId: topIcon.id, name: topIcon.name, icon: topIcon.icon, emoji: topIcon.unicodeEmoji } : null;
      guildStyles.set(member.userId, { nick: member.nick, color, gradient, roleIcon });
    }
    stylesByGuild.set(guildId, guildStyles);
  }

  return (channelId: string, authorId: string): MemberStyle => {
    const guildId = channelGuild.get(channelId);
    if (!guildId) return EMPTY_MEMBER_STYLE;
    return stylesByGuild.get(guildId)?.get(authorId) ?? EMPTY_MEMBER_STYLE;
  };
}

/** The LIKE escape character; a typed name's wildcards and this character itself are matched literally. */
export const LIKE_ESCAPE = '!';
const LIKE_SPECIAL = /[!%_]/g;
export const likeLiteral = (name: string): string => name.replace(LIKE_SPECIAL, (c) => `${LIKE_ESCAPE}${c}`);

/**
 * SQL ids of people with a username, display name or nickname outside hidden servers LIKE parameter `like` (named three times).
 * One pass each: a nickname lookup per user would scan members.
 */
export const namedUserIdsSql = (like: string): string => {
  const matches = `LIKE ${like} ESCAPE '${LIKE_ESCAPE}'`;
  return `SELECT id FROM users WHERE username ${matches} OR global_name ${matches}
  UNION SELECT user_id FROM members WHERE nick ${matches} AND guild_id NOT IN (SELECT id FROM hidden_ids)`;
};
