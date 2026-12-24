import { batchWrites, containedRoot, createStore, reportFailure } from '@plugin-sdk/renderer/containment';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { sameIds } from '@plugin-sdk/renderer/settings';
import { api } from '@/api';
import { createComputed, createMemo, createResource, createSignal, untrack } from 'solid-js';
import type { AppEvent, DirectoryChannel, DirectoryGuild, ReadStateCount } from '@shared/contract';
import { DM_CHANNEL_TYPES, DM_GUILD_ID, THREAD_CHANNEL_TYPES, byDmActivity, compareSnowflakes } from '@shared/discord';
import { PRIVATE_THREAD_TYPE } from '@shared/permissions';
import { chatUnreadCount } from '@shared/unread';
import { SETTINGS_KEYS } from '@shared/settings';
import { placesGuilds, type RulePlaces } from '@shared/rules';
import { onAppEvent, onArchiveChange } from './events';
import { setArchiveDirectory } from '@plugin-sdk/renderer/archiveScope';
import { keyedById } from './paged';
import { phoneDirectory } from './phoneDirectory';
import { unreadCounts } from './unreadCounts';

/** An in-place change to the directory an event carries, instead of reading it all again. */
type Patch = (guilds: DirectoryGuild[]) => DirectoryGuild[];
/** Patches since the newest directory read began: its answer may predate them, so they apply to it again. */
let sinceRead: Patch[] | null = null;
/** From a privacy change until a read after it succeeds: the directory shown may name hidden servers, so a failed read can't keep it. */
let privacyRead: PromiseWithResolvers<void> | null = null;
/** While the directory is still from before a privacy change: settles once it isn't. Null otherwise. */
export const directoryAfterPrivacy = (): Promise<void> | null => privacyRead?.promise ?? null;

let connection = 0;
let retryDirectory = false;
if (typeof window !== 'undefined') window.addEventListener?.(DESKTOP_CONNECTED_EVENT, () => {
  connection++;
  if (retryDirectory) void refetchDirectory();
});

async function readDirectory(): Promise<DirectoryGuild[]> {
  retryDirectory = false;
  const patches: Patch[] = [];
  sinceRead = patches;
  const wait = phoneDirectory.wait();
  if (wait) {
    await wait;
    if (sinceRead !== patches) return [];
  }
  const startedOn = connection;
  try {
    const guilds = await api.core.directory();
    const result = patches.reduce((g, patch) => patch(g), guilds);
    if (sinceRead === patches) {
      setArchiveDirectory(result);
      if (privacyRead) {
        mutateDirectory(result); // its waiters look before the resource takes this answer
        privacyRead.resolve();
        privacyRead = null;
      }
    }
    return result;
  } catch (error) {
    // A failed read must not throw from directory() into every view; the next invalidation reads again.
    if (sinceRead === patches && error instanceof DesktopUnreachableError) {
      retryDirectory = true;
      if (connection !== startedOn) queueMicrotask(() => { if (retryDirectory) void refetchDirectory(); });
    }
    reportFailure(error);
    // A bridge may throw synchronously during createResource's first fetch, before directoryResult is assigned.
    await Promise.resolve();
    if (!privacyRead) return untrack(() => directoryResult.latest) ?? [];
    if (sinceRead === patches) setArchiveDirectory([]);
    return [];
  } finally {
    if (sinceRead === patches) sinceRead = null;
  }
}

/** Servers and channels known to the archive, with opt-in flags and stored-message counts. */
const [directoryResult, { refetch, mutate: mutateDirectory }] = containedRoot(() => createResource(readDirectory, { initialValue: [], storage: keyedById }));
export const directory = (): DirectoryGuild[] => directoryResult() ?? [];
containedRoot(() => createComputed(() => {
  if (directory().length) phoneDirectory.clear();
}));

/** Window that collapses a local channel-read with the read-states-changed ack emitted milliseconds later. */
const CHANNEL_READ_REFETCH_COALESCE_MS = 50;
let pendingReadTimer: ReturnType<typeof setTimeout> | undefined;
let refetchInFlight: Promise<DirectoryGuild[] | null | undefined> | null = null;
let refetchQueued = false;

function clearPendingReadTimer(): void {
  if (pendingReadTimer === undefined) return;
  clearTimeout(pendingReadTimer);
  pendingReadTimer = undefined;
}

/** Each explicit invalidation reads core immediately, cancelling any pending read timer. */
export const refetchDirectory = (): Promise<DirectoryGuild[] | null | undefined> => {
  clearPendingReadTimer();
  phoneDirectory.release();
  const flight = Promise.resolve(refetch(false));
  refetchInFlight = flight;
  void flight.finally(() => {
    if (refetchInFlight !== flight) return;
    refetchInFlight = null;
    if (refetchQueued) {
      refetchQueued = false;
      void refetchDirectory();
    }
  });
  return flight;
};

/** Coalesces rapid event-driven invalidations while a directory read is already in flight into at most one follow-up. */
function coalescedRefetchDirectory(): void {
  clearPendingReadTimer();
  if (refetchInFlight) {
    refetchQueued = true;
    return;
  }
  void refetchDirectory();
}

/** Defers channel-read briefly so its companion read-states-changed event collapses both into a single directory read. */
function scheduleReadRefetch(): void {
  if (refetchInFlight) {
    refetchQueued = true;
    return;
  }
  if (pendingReadTimer !== undefined) return;
  pendingReadTimer = setTimeout(() => {
    pendingReadTimer = undefined;
    coalescedRefetchDirectory();
  }, CHANNEL_READ_REFETCH_COALESCE_MS);
}

function patchDirectory(patch: Patch): void {
  sinceRead?.push(patch);
  mutateDirectory((previous) => patch(previous ?? []));
}

/** A DM's newest message rises to `lastMessageId` (never falls), and the DMs keep Discord's order. */
const raiseDmActivity =
  (channelId: string, lastMessageId: string): Patch =>
  (guilds) =>
    guilds.map((g) =>
      g.id !== DM_GUILD_ID
        ? g
        : {
            ...g,
            channels: g.channels
              .map((c) =>
                c.id === channelId && c.dm && (!c.dm.lastMessageId || compareSnowflakes(lastMessageId, c.dm.lastMessageId) > 0)
                  ? { ...c, dm: { ...c.dm, lastMessageId } }
                  : c,
              )
              .sort(byDmActivity),
          },
    );

/** Each listed channel takes the read state fields `states` carry; a field left out keeps its value, as core does. */
const applyReadStates =
  (states: ReadStateCount[]): Patch =>
  (guilds) => {
    const byId = new Map(states.map((s) => [s.channelId, s]));
    const apply = (c: DirectoryChannel): DirectoryChannel => {
      const s = byId.get(c.id);
      if (!s) return c;
      const dm = c.dm && {
        ...c.dm,
        ...(s.ackId !== undefined ? { ackId: s.ackId } : {}),
        ...(s.muteEndsMs !== undefined ? { muteEndsMs: s.muteEndsMs } : {}),
      };
      return { ...c, ...(s.mentionCount !== undefined ? { mentionCount: s.mentionCount } : {}), ...(dm ? { dm } : {}) };
    };
    return guilds.map((g) => (g.channels.some((c) => byId.has(c.id)) ? { ...g, channels: g.channels.map(apply) } : g));
  };

/** Live unread/activity updates refresh the sidebar on the leading edge, coalescing bursts within this cooldown. */
const LIVE_DIRECTORY_REFRESH_COALESCE_MS = 150;
onArchiveChange({ kinds: ['messages', 'deletes', 'names', 'channels'], liveDelayMs: LIVE_DIRECTORY_REFRESH_COALESCE_MS }, () => coalescedRefetchDirectory());
// A read mark moved, here or on another surface: new and notable counts change.
onAppEvent('channel-read', () => scheduleReadRefetch());
onAppEvent('setting-changed', (e) => {
  if (e.key === SETTINGS_KEYS.countedBots || e.key === SETTINGS_KEYS.ai) void refetchDirectory();
});
onAppEvent('dm-activity', (e) => patchDirectory(raiseDmActivity(e.channelId, e.lastMessageId)));
onAppEvent('read-states-changed', (e) => {
  patchDirectory(applyReadStates(e.states));
  // Discord's read state also bounds the new and notable counts (a read in another client, the owner's message).
  coalescedRefetchDirectory();
});

/** Discord's unread chat, from the read states above: the host's counted 'chat' source. Not a panel id, so no panel dot. */
unreadCounts.host('discord-chat', { kind: 'chat', count: () => chatUnreadCount(directory()) });

/** Threads and forum posts are archived with their parent channel and listed under it, not as channels. */
export const isThread = (c: DirectoryChannel): boolean => THREAD_CHANNEL_TYPES.has(c.kind);
/** Only those added to it and moderators see it; other threads are public to whoever sees their channel. */
export const isPrivateThread = (c: DirectoryChannel): boolean => c.kind === PRIVATE_THREAD_TYPE;
/** Shown on a private thread: who can see it. */
export const PRIVATE_THREAD_HINT = 'Private thread: only people added to it and moderators can see it';

/** '@' for a DM or group DM, '#' for a server channel. */
export const channelSigil = (c: DirectoryChannel): string => (DM_CHANNEL_TYPES.has(c.kind) ? '@' : '#');

/** An archived channel with its server's name. */
export type ArchivedChannel = DirectoryChannel & { guildName: string };

const EMPTY_CHANNELS: readonly DirectoryChannel[] = [];
/** Per-channel guild id keyed independently so DM reorders and unrelated channel churn never wake message rows. */
const [guildByChannel, setGuildByChannel] = createStore<Record<string, string | undefined>>({});
const knownChannelGuilds = new Map<string, string>();

/** Lookups derive once per directory change: hot readers (a composer per keystroke) must not rescan every channel. */
const derived = containedRoot(() => {
  createComputed(() => {
    const next = new Map<string, string>();
    for (const g of directory()) {
      for (const c of g.channels) next.set(c.id, c.guildId);
    }
    batchWrites(() => {
      for (const [id, guildId] of next) {
        if (knownChannelGuilds.get(id) !== guildId) {
          knownChannelGuilds.set(id, guildId);
          setGuildByChannel(id, guildId);
        }
      }
      for (const id of [...knownChannelGuilds.keys()]) {
        if (!next.has(id)) {
          knownChannelGuilds.delete(id);
          setGuildByChannel(id, undefined);
        }
      }
    });
  });
  // Scan the directory and copy archived rows once. The other lists filter only that subset.
  const archived = createMemo(() => directory().flatMap((g) =>
    g.channels.filter((c) => c.optedIn).map((c) => ({ ...c, guildName: g.name })),
  ));
  const channels = createMemo(() => archived().filter((c) => !isThread(c)));
  const lists = {
    tf: archived,
    ff: channels,
    th: createMemo(() => archived().filter((c) => !c.localAiOnly)),
    fh: createMemo(() => channels().filter((c) => !c.localAiOnly)),
  };
  const byId = createMemo(() => new Map(directory().flatMap((g) => g.channels.map((c) => [c.id, c] as const))));
  const archivedById = createMemo(() => new Map(lists.tf().map((c) => [c.id, c] as const)));
  const serverGuildIds = createMemo(() => directory().filter((g) => g.id !== DM_GUILD_ID).map((g) => g.id), undefined, { equals: sameIds });
  const threadsByParent = createMemo(() => {
    const map = new Map<string, DirectoryChannel[]>();
    for (const g of directory()) {
      if (g.id === DM_GUILD_ID) continue;
      for (const c of g.channels) {
        if (!isThread(c) || !c.optedIn || !c.parentId || c.messageCount <= 0) continue;
        let list = map.get(c.parentId);
        if (!list) map.set(c.parentId, (list = []));
        list.push(c);
      }
    }
    for (const list of map.values()) list.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return map;
  });
  return { lists, byId, archivedById, serverGuildIds, threadsByParent };
});

/** Archived channels in directory order: threads only when `threads`, and no local-AI-only ones when `hostedAi` (Jev reads them). */
export const archivedChannels = (opts: { threads?: boolean; hostedAi?: boolean } = {}): readonly ArchivedChannel[] =>
  derived.lists[`${opts.threads ? 't' : 'f'}${opts.hostedAi ? 'h' : 'f'}` as keyof typeof derived.lists]();

/** Archived channels in an order messages don't change: DMs by name, not by activity. For lists edited in place, where a moved row loses the focus. */
export const archivedChannelsByPlace = (): readonly ArchivedChannel[] => {
  const channels = archivedChannels();
  const isDm = (c: ArchivedChannel): boolean => c.guildId === DM_GUILD_ID;
  const dms = channels.filter(isDm).sort((a, b) => a.name.localeCompare(b.name) || compareSnowflakes(a.id, b.id));
  return [...dms, ...channels.filter((c) => !isDm(c))];
};

/** An archived channel or thread by id. */
export const archivedChannelById = (id: string): ArchivedChannel | undefined => derived.archivedById().get(id) ?? phoneDirectory.channel(id);

/** '#name' (or '@name' for a DM), then ' · server' when `guildName` is given. */
export const channelLabel = (c: DirectoryChannel, guildName?: string): string => `${channelSigil(c)}${c.name}${guildName ? ` · ${guildName}` : ''}`;

/** A known channel by id. */
export const channelById = (id: string): DirectoryChannel | undefined => derived.byId().get(id) ?? phoneDirectory.channel(id);

/** Stable per-channel guild id; notifies only when this channel's own guild mapping is added, changed or removed. */
export const channelGuildId = (id: string): string | undefined => guildByChannel[id] ?? phoneDirectory.channel(id)?.guildId;

/** Non-DM server ids in sidebar order; unchanged across channel count or DM activity updates. */
export const serverGuildIds = (): readonly string[] => derived.serverGuildIds();

/** The servers a rule's Where covers, as far as the directory knows them (placesGuilds). */
export const placesGuildIds = (places: RulePlaces | undefined): string[] =>
  placesGuilds(places, { guildIds: directory().map((g) => g.id), guildOf: channelGuildId });

/** Archived threads (and forum posts) of a channel that hold messages, most recently active first. */
export const threadsOf = (parentId: string): readonly DirectoryChannel[] => derived.threadsByParent().get(parentId) ?? EMPTY_CHANNELS;
function scopeChanged(): void {
  phoneDirectory.clear();
  void refetchDirectory();
}
onAppEvent('opt-in-changed', scopeChanged);
onAppEvent('privacy-changed', () => {
  privacyRead ??= Promise.withResolvers();
  scopeChanged();
});
// A closed DM's avatar comes from its messages, which needs the owner known: read before READY named them, it had none.
onAppEvent('self-changed', scopeChanged);

const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set());
/** Guild ids (or '' for the server list) whose directory fetch is in flight. */
export const directoryLoading = loading;

export async function loadDirectory(guildId?: string): Promise<void> {
  const key = guildId ?? '';
  setLoading((s) => new Set(s).add(key));
  try {
    await api.discord.refreshDirectory(guildId);
    await refetchDirectory();
  } finally {
    setLoading((s) => {
      const next = new Set(s);
      next.delete(key);
      return next;
    });
  }
}

export const setChannelOptIn = (channelId: string, on: boolean): Promise<void> => api.discord.setOptIn(channelId, on);

type SyncProgress = Extract<AppEvent, { type: 'sync-progress' }>;
/** Latest sync progress per channel id. */
export const [syncProgress, setSyncProgress] = createStore<Record<string, SyncProgress>>({});
onAppEvent('sync-progress', (e) => setSyncProgress(e.channelId, e));
