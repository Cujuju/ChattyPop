// Live Discord gateway events main forwards (ARCHIVED_GATEWAY_EVENTS), applied to the archive as they arrive.
import { changedMessages, wholeChannel, type NoteArchiveChange } from '@shared/archiveChanges';
import { snowflakeToMs as messageTs } from '@shared/discord';
import { utcDay } from './archiveChangeSource';
import type { ArchivedGatewayEvent } from '@shared/contract';
import { DM_CHANNEL_TYPES, snowflakeToMs, type GatewayGuildPeople, type GatewayReadyPeople, type RawMemberPatch, type RawMessage, type RawMessageUpdate, type RawPrivateChannel, type RawRole, type RawThread, type RawUser, type RawUserPatch } from '@shared/discord';
import type { Archive } from './archive';
import type { PollVoteEvent } from './pollVotes';
import { ARRIVAL } from './arrival';

export interface GatewayDeps {
  /** Archived rows changed: named messages of a channel, or all rows (channel '' = no one channel). */
  changed: NoteArchiveChange;
  /** Start of the history window sync fills; older threads aren't archived. */
  backfillFromMs(channelId: string): number;
  /** The signed-in user; null until main has said. */
  selfId(): string | null;
  /** A DM's newest message id rose (dm-activity): one row changed, not the list. */
  dmActivity(channelId: string, lastMessageId: string): void;
  /** When auto-archiving DMs was turned on (ms); null while off. */
  autoArchiveSinceMs(): number | null;
  /** Auto-archive opted this DM in, before its message was stored. */
  optedIn(channelId: string): void;
}

function applyGuildPeople(a: Archive, g: GatewayGuildPeople): void {
  if (!g.id) return;
  a.upsertMembers(g.id, g.members ?? []);
  // Presence describes identity, not membership or permission to see a channel.
  a.upsertUsers((g.presences ?? []).flatMap((p) => p.user ? [p.user] : []));
}

export function applyGatewayEvent(a: Archive, t: ArchivedGatewayEvent, d: unknown, deps: GatewayDeps): void {
  a.reportChangesWith(deps.changed);
  switch (t) {
    case 'READY':
    case 'READY_SUPPLEMENTAL': {
      const r = d as GatewayReadyPeople;
      a.upsertUsers([...(r.users ?? []), ...(r.user ? [r.user] : [])]);
      (r.guilds ?? []).forEach((g, i) => {
        applyGuildPeople(a, g);
        // The same guild ordering is used by the existing channel-access reader.
        if (g.id) a.upsertMembers(g.id, r.merged_members?.[i] ?? []);
      });
      return;
    }
    case 'GUILD_CREATE':
      applyGuildPeople(a, d as GatewayGuildPeople);
      return;
    case 'USER_UPDATE':
      a.upsertUsers([d as RawUserPatch]);
      return;
    case 'PRESENCE_UPDATE': {
      const p = d as { user?: RawUserPatch };
      if (p.user) a.upsertUsers([p.user]);
      return;
    }
    case 'MESSAGE_CREATE': {
      const m = d as RawMessage;
      // Every DM's activity is kept, archived or not; ingest stores content only for archived channels. A server's
      // message (it names its server) costs no lookup.
      if (!m.guild_id) {
        const touch = a.touchChannel(m.channel_id, m.id);
        if (touch.rose) deps.dmActivity(m.channel_id, m.id);
        // A closed DM opened again: the list changed.
        if (touch.reopened) deps.changed(wholeChannel(''), ['channels']);
        // Auto-archive opts the DM in before ingest, so this first message is stored.
        const since = deps.autoArchiveSinceMs();
        if (since !== null && snowflakeToMs(m.id) > since && a.autoArchive(m.channel_id, deps.selfId())) deps.optedIn(m.channel_id);
      }
      a.ingestMessages([m], ARRIVAL.gateway);
      return;
    }
    case 'MESSAGE_UPDATE': {
      const u = d as RawMessageUpdate;
      if (a.isOptedIn(u.channel_id)) {
        a.applyUpdate(u);
      }
      return;
    }
    case 'MESSAGE_DELETE': {
      const { id, channel_id } = d as { id: string; channel_id: string };
      if (a.markDeleted(channel_id, id, Date.now())) {
        deps.changed(changedMessages(channel_id, [id]), ['deletes'], { day: utcDay(messageTs(id)), live: true });
      }
      return;
    }
    case 'MESSAGE_REACTION_ADD':
    case 'MESSAGE_REACTION_REMOVE':
    case 'MESSAGE_REACTION_REMOVE_ALL':
    case 'MESSAGE_REACTION_REMOVE_EMOJI': {
      const r = d as Parameters<Archive['applyReaction']>[1];
      if (a.applyReaction(t, r, deps.selfId())) deps.changed(changedMessages(r.channel_id, [r.message_id]), ['reactions'], { day: utcDay(messageTs(r.message_id)), live: true });
      return;
    }
    case 'MESSAGE_POLL_VOTE_ADD':
    case 'MESSAGE_POLL_VOTE_REMOVE': {
      const v = d as PollVoteEvent;
      if (a.applyPollVote(t, v, deps.selfId())) deps.changed(changedMessages(v.channel_id, [v.message_id]), ['polls'], { day: utcDay(messageTs(v.message_id)), live: true });
      return;
    }
    case 'THREAD_CREATE':
    case 'THREAD_UPDATE':
      a.upsertThreads([d as RawThread], deps.backfillFromMs);
      deps.changed(wholeChannel(''), ['channels']);
      return;
    case 'THREAD_LIST_SYNC':
      a.upsertThreads((d as { threads?: RawThread[] }).threads ?? [], deps.backfillFromMs);
      deps.changed(wholeChannel(''), ['channels']);
      return;
    // Server nicknames: the name Discord shows for a person. Chunks answer the client's requests for the authors it renders.
    // Name writes report themselves (nameWrites.ts).
    case 'GUILD_MEMBERS_CHUNK': {
      const c = d as { guild_id: string; members?: RawMemberPatch[] };
      a.upsertMembers(c.guild_id, c.members ?? []);
      return;
    }
    case 'GUILD_MEMBER_ADD':
    case 'GUILD_MEMBER_UPDATE': {
      const m = d as RawMemberPatch & { guild_id: string };
      a.upsertMembers(m.guild_id, [m], t === 'GUILD_MEMBER_UPDATE' ? 'patch' : 'snapshot');
      return;
    }
    case 'GUILD_MEMBER_REMOVE': {
      const r = d as { guild_id: string; user?: { id?: string } };
      if (!r.user?.id) return;
      a.markMemberLeft(r.guild_id, r.user.id);
      return;
    }
    case 'GUILD_MEMBER_LIST_UPDATE': {
      // The member sidebar: SYNC ops carry `items`, INSERT/UPDATE one `item`; group headers carry no member.
      const l = d as { guild_id: string; ops?: { items?: { member?: RawMemberPatch }[]; item?: { member?: RawMemberPatch } }[] };
      const members = (l.ops ?? []).flatMap((op) => [...(op.items ?? []), ...(op.item ? [op.item] : [])]).flatMap((i) => (i.member ? [i.member] : []));
      a.upsertMembers(l.guild_id, members, 'patch');
      return;
    }
    // Roles colour and mark members' names; READY and GUILD_CREATE lists arrive through replaceGuildRoles.
    case 'GUILD_ROLE_CREATE':
    case 'GUILD_ROLE_UPDATE': {
      const r = d as { guild_id: string; role: RawRole };
      a.applyRoleChange({ kind: 'put', guildId: r.guild_id, role: r.role });
      return;
    }
    case 'GUILD_ROLE_DELETE':
      a.applyRoleChange({ kind: 'delete', roleId: (d as { role_id: string }).role_id });
      return;
    case 'MESSAGE_DELETE_BULK': {
      const { ids, channel_id } = d as { ids: string[]; channel_id: string };
      if (a.isOptedIn(channel_id)) {
        const now = Date.now();
        const deleted = ids.filter((id) => a.markDeleted(channel_id, id, now));
        deleted.forEach((id) => deps.changed(changedMessages(channel_id, [id]), ['deletes'], { day: utcDay(messageTs(id)), live: true }));
      }
      return;
    }
    // DMs and group DMs only; server channels arrive through the directory's own fetches.
    case 'CHANNEL_CREATE':
    case 'CHANNEL_UPDATE':
    case 'CHANNEL_DELETE': {
      const c = d as RawPrivateChannel;
      if (!DM_CHANNEL_TYPES.has(c.type)) return;
      if (t !== 'CHANNEL_DELETE') a.upsertPrivateChannel(deps.selfId(), c, t === 'CHANNEL_CREATE');
      else if (!a.closePrivateChannel(c.id, Date.now())) return;
      deps.changed(wholeChannel(''), ['channels']);
      return;
    }
    case 'CHANNEL_RECIPIENT_ADD':
    case 'CHANNEL_RECIPIENT_REMOVE': {
      const r = d as { channel_id: string; user: RawUser };
      if (a.changeRecipient(r.channel_id, r.user, t === 'CHANNEL_RECIPIENT_ADD', deps.selfId())) deps.changed(wholeChannel(''), ['channels']);
      return;
    }
    default:
      // Every forwarded event needs a case: a new ARCHIVED_GATEWAY_EVENTS entry fails to compile here until handled.
      t satisfies never;
  }
}
