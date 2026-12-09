// Maintains gateway read states and unread mentions, and acknowledges channels read from ChattyPop.
import { POLL_RESULT_MESSAGE_TYPE } from '@shared/polls';
import { namesOwner, pingsOwner, type MessagePings } from '@shared/pings';
import type { ReadStateCount, ReadStateScope } from '@shared/contract';
import { DM_CHANNEL_TYPES, MUTED_FOREVER, compareSnowflakes } from '@shared/discord';
import type { DiscordApi } from './api';
import type { GatewayTap } from './gatewayTap';
import type { OwnerSession } from './ownerSession';
import { entriesOf } from './readyLists';

/** Read state type of channel message unreads; other types (events, onboarding) aren't channels. */
const CHANNEL_READ_STATE = 0;
/** Message types that never count in a DM (a member removed) or never reset it when the owner sent them (a poll's result). */
const RECIPIENT_REMOVE_MESSAGE = 2;

interface RawReadState {
  id: string;
  read_state_type?: number;
  last_message_id?: string | null;
  mention_count?: number;
}

interface RawMute {
  muted?: boolean;
  mute_config?: { end_time?: string | null } | null;
}

interface RawGuildSettings extends RawMute {
  guild_id: string | null;
  suppress_everyone?: boolean;
  suppress_roles?: boolean;
  channel_overrides?: (RawMute & { channel_id: string })[];
}

/** What decides whether a new message pings the owner. */
export interface PingMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  type?: number;
  author?: { id: string };
  mentions?: { id: string }[];
  mention_roles?: string[];
  mention_everyone?: boolean;
}

/** When a mute ends (ms; MUTED_FOREVER without an end); null when not muted or its end can't be read. */
const muteEndsMs = (m: RawMute | undefined): number | null => {
  if (m?.muted !== true) return null;
  const end = m.mute_config?.end_time;
  if (!end) return MUTED_FOREVER;
  const ms = Date.parse(end);
  return Number.isNaN(ms) ? null : ms;
};

const mutedNow = (m: RawMute, now: number): boolean => {
  const end = muteEndsMs(m);
  return end !== null && end > now;
};

interface ReadState {
  /** The last acknowledged message (ours while an ack is sending); null when the channel was never read; absent while unknown. */
  ackId?: string | null;
  /** Mentions whose messages aren't known (READY's or a MESSAGE_ACK's count): taken to be at or before any later ack. */
  counted: number;
  /** Messages this session that pinged the owner, newer than `ackId`. */
  pings: string[];
}


const mentionsOf = (s: ReadState): number => s.counted + s.pings.length;
const UNREAD: ReadState = { counted: 0, pings: [] };

interface AckQueue {
  next: string | null;
}

/** Tracks READY mentions, unsuppressed pings and unmuted DMs; reads/owner messages reset counts. DM state includes ack/mute; server mention-on-all-messages behavior is unsupported. */
export class ReadStates {
  /** The account these read states are of: OwnerSession's, as of the session's READY. */
  private self: string | null = null;
  /** A MESSAGE_ACK's field names were noted this session (they are undocumented). */
  private ackSeen = false;
  private readonly states = new Map<string, ReadState>();
  /** Discord's state from before an ack of ours, by channel, while it is sending: a failure returns to it. */
  private readonly rollbacks = new Map<string, ReadState>();
  /** Channels with an ack in flight, each with the newer message to ack once it lands (null: none). */
  private readonly sending = new Map<string, AckQueue>();
  /** The owner's roles, by server. */
  private readonly roles = new Map<string, readonly string[]>();
  /** The owner's notification settings, by server ('' = DMs). */
  private readonly settings = new Map<string, RawGuildSettings>();
  /** DMs and group DMs this session has seen: their counts carry read and mute state. */
  private readonly dms = new Set<string>();
  /** A full settings list arrived for this account: a DM without an override is known unmuted. */
  private settingsFull = false;

  /** Subscribe before the client opens its socket (as the tap requires), or READY is missed. */
  constructor(
    tap: GatewayTap,
    /** Names the account each gateway session's READY is for. */
    private readonly owner: Pick<OwnerSession, 'accountOf'>,
    private readonly api: Pick<DiscordApi, 'post'>,
    /** Counts changed; `scope`: merged, or every channel's (READY), others dropping to zero ('reset': a new account's). */
    private readonly onCounts: (counts: ReadStateCount[], scope: ReadStateScope) => void,
    /** Session-health notes (diagnostics.log): counts and field names only, never ids or content. */
    private readonly diag: (event: string, data: Record<string, unknown>) => void,
    private readonly now: () => number = Date.now,
  ) {
    tap.on('dispatch', ({ t, d, socketId }) => {
      // Only the owner session's READY: a late one from a closed socket may be another account's.
      if (t === 'READY') this.ready(d as Record<string, unknown>, owner.accountOf(socketId));
      else this.apply(t, d);
    });
  }

  /** Optimistically acknowledges reads, preserving later pings. Serializes/coalesces channel acks; failures restore Discord state plus intervening pings. */
  ack(channelId: string, messageId: string): void {
    const before = this.states.get(channelId) ?? UNREAD;
    if (before.ackId && compareSnowflakes(messageId, before.ackId) <= 0) return;
    if (!this.rollbacks.has(channelId)) this.rollbacks.set(channelId, before);
    this.put(channelId, { ackId: messageId, counted: 0, pings: before.pings.filter((id) => compareSnowflakes(id, messageId) > 0) });
    const pending = this.sending.get(channelId);
    if (pending) {
      pending.next = messageId;
      return;
    }
    const queue: AckQueue = { next: null };
    this.sending.set(channelId, queue);
    void this.send(channelId, messageId, this.self, queue);
  }

  private async send(channelId: string, messageId: string, self: string | null, queue: AckQueue): Promise<void> {
    queue.next = null;
    try {
      // token: the old ack token, which Discord's read state service ignores and answers null. The guard keeps an ack
      // from going out after another account signed in.
      await this.api.post(`channels/${channelId}/messages/${messageId}/ack`, { token: null }, {
        guard: () => {
          if (this.self !== self || this.sending.get(channelId) !== queue) throw new Error('Another Discord account signed in.');
        },
      });
    } catch (err) {
      this.diag('read-state-ack-failed', { message: err instanceof Error ? err.message : String(err) });
      if (this.sending.get(channelId) !== queue) return;
      const back = this.rollbacks.get(channelId);
      // A newer ack queued covers this one; with none, Discord's state stands.
      if (!queue.next && back && self === this.self) {
        this.rollbacks.delete(channelId);
        this.put(channelId, back);
      }
    }
    if (this.sending.get(channelId) !== queue) return;
    const next = queue.next;
    if (next && self === this.self) return this.send(channelId, next, self, queue);
    this.sending.delete(channelId);
    this.rollbacks.delete(channelId);
  }

  /** Discord's answer to a settings write (a DM mute): applied as the gateway's update for it, which may come later. */
  settingsChanged(settings: unknown): void {
    const s = settings as Partial<RawGuildSettings> | null;
    if (s && Array.isArray(s.channel_overrides)) this.apply('USER_GUILD_SETTINGS_UPDATE', { ...s, guild_id: s.guild_id ?? null });
  }

  private apply(t: string, d: unknown): void {
    switch (t) {
      // Newer clients get the owner's members here, after READY.
      case 'READY_SUPPLEMENTAL':
        return this.ownRoles(d as Record<string, unknown>);
      case 'GUILD_CREATE': {
        const g = d as { id: string; members?: { user?: { id: string }; roles?: string[] }[] };
        const me = g.members?.find((m) => m.user?.id === this.self);
        if (me?.roles) this.roles.set(g.id, me.roles);
        return;
      }
      case 'GUILD_MEMBER_UPDATE': {
        const m = d as { guild_id: string; user?: { id: string }; roles?: string[] };
        if (m.user?.id === this.self && m.roles) this.roles.set(m.guild_id, m.roles);
        return;
      }
      case 'USER_GUILD_SETTINGS_UPDATE': {
        const updates = (Array.isArray(d) ? d : [d]) as RawGuildSettings[];
        for (const s of updates) this.settings.set(s.guild_id ?? '', s);
        // DM overrides changed: every DM's mute is sent again, so a dropped override unmutes it.
        if (updates.some((s) => !s.guild_id)) this.onCounts([...this.dms].map((id) => this.count(id)), 'merge');
        return;
      }
      case 'CHANNEL_CREATE': {
        const c = d as { id: string; type: number };
        if (!DM_CHANNEL_TYPES.has(c.type)) return;
        // A DM (re)opened: its read state and mute, cached since READY, reach core now.
        this.dms.add(c.id);
        this.onCounts([this.count(c.id)], 'merge');
        return;
      }
      case 'MESSAGE_ACK': {
        const a = d as { channel_id: string; message_id: string; mention_count?: number | null; manual?: boolean; ack_type?: number };
        if ((a.ack_type ?? CHANNEL_READ_STATE) !== CHANNEL_READ_STATE) return;
        if (!this.ackSeen) this.diag('read-state-ack-fields', { fields: Object.keys(a) });
        this.ackSeen = true;
        this.acknowledged(a.channel_id, a.message_id, a.mention_count, a.manual === true);
        return;
      }
      case 'MESSAGE_CREATE': {
        const m = d as PingMessage;
        if (!m.guild_id) this.dms.add(m.channel_id);
        return this.message(m);
      }
    }
  }

  /**
   * A READY for another account drops everything cached for the last one. Otherwise a partial (or absent) list merges:
   * what it leaves out keeps its cached value.
   */
  private ready(d: Record<string, unknown>, self: string | null): void {
    if (self === null) return;
    const switched = this.self !== null && self !== this.self;
    if (self !== this.self) this.sending.clear();
    if (switched) {
      this.states.clear();
      this.settings.clear();
      this.dms.clear();
      this.settingsFull = false;
    }
    this.self = self;
    this.roles.clear();
    this.ownRoles(d);

    const settings = entriesOf<RawGuildSettings>(d['user_guild_settings']);
    if (!settings.partial) {
      this.settings.clear();
      this.settingsFull = true;
    }
    for (const s of settings.entries) this.settings.set(s.guild_id ?? '', s);
    const privateChannels = entriesOf<{ id: string }>(d['private_channels']);
    if (!privateChannels.partial) this.dms.clear();
    for (const c of privateChannels.entries) this.dms.add(c.id);
    const { entries, partial } = entriesOf<RawReadState>(d['read_state']);
    const cached = new Map(this.states);
    if (!partial) this.states.clear();
    this.rollbacks.clear();
    for (const r of entries) {
      if ((r.read_state_type ?? CHANNEL_READ_STATE) !== CHANNEL_READ_STATE) continue;
      // A field an entry leaves out keeps what was cached for it.
      const was = cached.get(r.id);
      const ackId = 'last_message_id' in r ? (r.last_message_id ?? null) : was?.ackId;
      this.states.set(r.id, {
        ...(ackId !== undefined ? { ackId } : {}),
        ...(typeof r.mention_count === 'number' ? { counted: r.mention_count, pings: [] } : { counted: was?.counted ?? 0, pings: was?.pings ?? [] }),
      });
    }
    // After a switch core's stored states are the last account's: all of them go.
    this.onCounts(this.counts(), switched ? 'reset' : partial ? 'merge' : 'replace');
    this.diag('read-states-ready', {
      fields: Object.keys(d),
      readState: Array.isArray(d['read_state']) ? 'array' : typeof d['read_state'],
      entries: entries.length,
      entryFields: Object.keys(entries[0] ?? {}),
      partial,
      mentioned: [...this.states.values()].filter((s) => mentionsOf(s) > 0).length,
      serversWithRoles: this.roles.size,
      settings: this.settings.size,
    });
  }

  /** The owner's roles from `merged_members`: one list per server, in the order of the payload's `guilds`. */
  private ownRoles(d: Record<string, unknown>): void {
    const guilds = (d['guilds'] as { id: string }[] | undefined) ?? [];
    const members = (d['merged_members'] as { user_id: string; roles?: string[] }[][] | undefined) ?? [];
    guilds.forEach((g, i) => {
      const me = members[i]?.find((m) => m.user_id === this.self);
      if (me?.roles) this.roles.set(g.id, me.roles);
    });
    if (members.length) this.diag('read-states-roles', { servers: guilds.length, withRoles: this.roles.size });
  }

  private message(m: PingMessage): void {
    const state = this.states.get(m.channel_id) ?? UNREAD;
    if (this.self !== null && m.author?.id === this.self) {
      // Sending reads the channel up to it; a late or replayed older message moves nothing back.
      const newer = !state.ackId || compareSnowflakes(m.id, state.ackId) > 0;
      if (m.type !== POLL_RESULT_MESSAGE_TYPE && newer) this.confirm(m.channel_id, { ackId: m.id, counted: 0, pings: [...state.pings.filter((id) => compareSnowflakes(id, m.id) > 0)] });
      return;
    }
    if (state.ackId && compareSnowflakes(m.id, state.ackId) <= 0) return;
    if (state.pings.includes(m.id) || !this.pings(m)) return;
    // An ack sending may fail: the state it returns to counts this ping too.
    const back = this.rollbacks.get(m.channel_id);
    if (back && !(back.ackId && compareSnowflakes(m.id, back.ackId) <= 0)) this.rollbacks.set(m.channel_id, { ...back, pings: [...back.pings, m.id] });
    this.put(m.channel_id, { ...state, pings: [...state.pings, m.id] });
  }

  /** Discord's rule for a new message counting as a mention: a DM unless muted, else the server ping rule (pingsOwner). */
  private pings(m: PingMessage): boolean {
    const facts: MessagePings = { mentionIds: (m.mentions ?? []).map((u) => u.id), mentionRoleIds: m.mention_roles ?? [], mentionsEveryone: m.mention_everyone === true };
    if (!m.guild_id) {
      const dmSettings = this.settings.get('')?.channel_overrides?.find((o) => o.channel_id === m.channel_id);
      return m.type !== RECIPIENT_REMOVE_MESSAGE && (namesOwner(facts, this.self) || !dmSettings || !mutedNow(dmSettings, this.now()));
    }
    const guild = this.settings.get(m.guild_id);
    return pingsOwner(facts, {
      id: this.self,
      roles: this.roles.get(m.guild_id) ?? [],
      suppressRoles: guild?.suppress_roles === true,
      suppressEveryone: guild?.suppress_everyone === true,
    });
  }

  private put(channelId: string, state: ReadState): void {
    this.states.set(channelId, state);
    this.onCounts([this.count(channelId)], 'merge');
  }

  /** Gateway acknowledgments retain later pings; older echoes confirm rollback state without undoing a pending read. */
  private acknowledged(channelId: string, messageId: string, count: number | null | undefined, manual: boolean): void {
    const state = this.states.get(channelId) ?? UNREAD;
    const back = this.rollbacks.get(channelId);
    const confirmed = back ?? state;
    if (!manual && confirmed.ackId && compareSnowflakes(messageId, confirmed.ackId) < 0) return;
    const pings = confirmed.pings.filter((id) => compareSnowflakes(id, messageId) > 0);
    const read: ReadState = { ackId: messageId, counted: typeof count === 'number' ? Math.max(0, count - pings.length) : state.counted, pings };
    if (!manual && back && state.ackId && compareSnowflakes(messageId, state.ackId) < 0) {
      this.rollbacks.set(channelId, read);
      return;
    }
    this.confirm(channelId, read);
  }

  /** Discord's own word on a channel (its ack, or the owner's message): an ack of ours sending has nothing to return to. */
  private confirm(channelId: string, state: ReadState): void {
    this.rollbacks.delete(channelId);
    this.put(channelId, state);
  }

  /** Persists known mention/ack fields and DM mute end. Omits unknown session fields so stored values survive. */
  private count(channelId: string): ReadStateCount {
    const s = this.states.get(channelId);
    const count: ReadStateCount = { channelId, ...(s ? { mentionCount: mentionsOf(s) } : {}) };
    if (s?.ackId !== undefined) count.ackId = s.ackId;
    if (!this.dms.has(channelId)) return count;
    const dmSettings = this.settings.get('');
    if (dmSettings || this.settingsFull) count.muteEndsMs = muteEndsMs(dmSettings?.channel_overrides?.find((o) => o.channel_id === channelId));
    return count;
  }

  private counts(): ReadStateCount[] {
    return [...new Set([...this.states.keys(), ...this.dms])].map((id) => this.count(id));
  }
}
