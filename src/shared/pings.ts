// Whether a server message pings the owner: one rule for the Archive's highlight and the sidebar's mention counts.

/** Who a message pinged, as Discord reports it. */
export interface MessagePings {
  /** Users pinged: @mentions, and a reply's author when the reply pings. */
  mentionIds: readonly string[];
  /** Roles pinged (`mention_roles`). */
  mentionRoleIds: readonly string[];
  /** An @everyone or @here that pinged. */
  mentionsEveryone: boolean;
}

/** The owner as a message's server knows them. */
export interface OwnerPings {
  /** null before the account is known. */
  id: string | null;
  /** Their roles in the message's server; empty when unknown. */
  roles: readonly string[];
  /** Their notification settings for that server; absent ones don't suppress. */
  suppressRoles?: boolean;
  suppressEveryone?: boolean;
}

/** The owner is among the users pinged. */
export const namesOwner = (m: MessagePings, ownerId: string | null): boolean => ownerId !== null && m.mentionIds.includes(ownerId);

/** Discord's rule (docs.discord.food → Read State → Message Create): named, one of their roles, or @everyone / @here, unless suppressed. */
export const pingsOwner = (m: MessagePings, o: OwnerPings): boolean =>
  namesOwner(m, o.id) || (!o.suppressRoles && m.mentionRoleIds.some((r) => o.roles.includes(r))) || (!o.suppressEveryone && m.mentionsEveryone);
