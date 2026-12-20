// Core methods over the archive itself: directory, channels, ingest and sync, message pages.
import { aiSettingsFrom } from '@shared/aiProviders';
import { changedMessages, wholeChannel, type NoteArchiveChange } from '@shared/archiveChanges';
import { noteMessageChanges, utcDay } from './archiveChangeSource';
import { DM_GUILD_ID, snowflakeToMs } from '@shared/discord';
import type { AppEvent, CoreMethods } from '@shared/contract';
import { SETTINGS_KEYS } from '@shared/settings';
import type { Archive } from './archive';
import { getSetting, type Db } from './db';
import { applyGatewayEvent, type GatewayDeps } from './gatewayEvents';
import { readHost } from './reads/archiveReads';
import { directoryMatch } from './queries/directory';
import type { DirectoryGuild } from '@shared/contract';
import { archivedBots } from './queries/bots';
import { messagesByIds } from './queries/messages';
import { messagePageAsync, messageWindowAsync, savedWritableChannelsAsync, syncStateAsync } from './queries/hostAsync';
import { privacyScope, visibleChannelIds } from './queries/privacy';
import { filterSavedMessages, savedTargetVisible } from './queries/savedMessages';
import { lastReader, markRead, newestMessageId, unreadMark, unreadSnapshot } from './queries/readMarks';
import { putGuildOrder } from './queries/guildOrder';
import { putReadStates } from './queries/readStates';
import { applyAccessFacts } from './access';
import { ARRIVAL } from './arrival';
import { archiveRefusal, dmLastMessageId, openDmWith, privateChannelFacts, privateChannelIds, setAutoDeclined } from './privateChannels';

type Handlers = Pick<
  CoreMethods,
  | 'directory'
  | 'channelUnread'
  | 'channelUnreadSnapshot'
  | 'archivedBots'
  | 'markChannelRead'
  | 'markDmRead'
  | 'upsertGuilds'
  | 'upsertChannels'
  | 'setOptIn'
  | 'optedInChannels'
  | 'syncable'
  | 'upsertThreads'
  | 'channelInfo'
  | 'replacePrivateChannels'
  | 'privateChannel'
  | 'dmWith'
  | 'applyDmWrite'
  | 'privateChannelIds'
  | 'setChannelPolicy'
  | 'setGuildHideInPrivacy'
  | 'privacyScope'
  | 'filterSavedMessages'
  | 'savedTargetVisible'
  | 'savedWritableChannels'
  | 'ingestMessages'
  | 'applyGatewayEvent'
  | 'replaceGuildRoles'
  | 'applyAccessFacts'
  | 'putReadStates'
  | 'putGuildOrder'
  | 'syncState'
  | 'reconcileDeletes'
  | 'newestStoredId'
  | 'messagePage'
  | 'messageWindow'
  | 'messageById'
  | 'messagesByIds'
  | 'applyOwnSend'
  | 'applyOwnEdit'
  | 'applyOwnDelete'
  | 'applyOwnReaction'
  | 'applyOwnPollVote'
  | 'ingestSyncPage'
>;

export function archiveHandlers(o: {
  ready: () => { db: Db; archive: Archive };
  emit: (e: AppEvent) => void;
  /** An archive write touched this channel ('' = none in particular); coalesced into one UI refresh. */
  noteChanged: NoteArchiveChange;
  /** Start of the history window sync fills. */
  backfillFromMs: (channelId: string) => number;
  /** The signed-in user; null until main has said. */
  selfId: () => string | null;
  /** End of the previous app session. */
  lastSeenAt: () => number;
  /** Re-applies text retention (a channel's tier changed). */
  applyTextTier: () => Promise<void>;
  /** When auto-archiving DMs was turned on (ms); null while off. */
  autoArchiveSinceMs: () => number | null;
}): Handlers {
  const archive = (): Archive => { const a = o.ready().archive; a.reportChangesWith(o.noteChanged); return a; };
  const gatewayDeps: GatewayDeps = {
    changed: o.noteChanged,
    backfillFromMs: o.backfillFromMs,
    selfId: o.selfId,
    dmActivity: (channelId, lastMessageId) => {
      if (visibleChannelIds(o.ready().db, [channelId]).has(channelId)) o.emit({ type: 'dm-activity', channelId, lastMessageId });
    },
    autoArchiveSinceMs: o.autoArchiveSinceMs,
    optedIn: (channelId) => o.emit({ type: 'opt-in-changed', optedIn: channelId }),
  };
  /** Archives a channel or stops (a DM taken out is declined for auto-archive); a DM must be one the account may archive. */
  const setArchiving = (channelId: string, on: boolean): void => {
    const refused = on ? archiveRefusal(o.ready().db, channelId, o.selfId()) : null;
    if (refused) throw new Error(refused);
    archive().setOptIn(channelId, on);
    setAutoDeclined(o.ready().db, channelId, !on);
    o.emit({ type: 'opt-in-changed', ...(on ? { optedIn: channelId } : {}) });
  };
  /** Whose messages are the owner's own: the account signed in, else the last one, so a restart counts none before READY. */
  const reader = (db: Db): string | null => o.selfId() ?? lastReader(db);
  const directoryRead = (db: Db) => ({
    unseen: o.lastSeenAt(), self: o.selfId(), reader: reader(db),
    notable: aiSettingsFrom(getSetting(db, SETTINGS_KEYS.ai)).jev.catchUpBadges ? directoryMatch() : null,
  });
  return {
    directory: () => {
      const db = o.ready().db;
      return readHost<DirectoryGuild>(db, { kind: 'directory', ...directoryRead(db) }, undefined, 'interactive');
    },
    channelUnread: (channelId, sinceId, localReadId) => {
      const db = o.ready().db;
      return unreadMark(db, channelId, o.lastSeenAt(), reader(db), sinceId, localReadId);
    },
    channelUnreadSnapshot: (channelId) => {
      const db = o.ready().db;
      return unreadSnapshot(db, channelId, o.lastSeenAt(), reader(db));
    },
    archivedBots: () => archivedBots(o.ready().db, o.selfId()),
    markChannelRead: (channelId, messageId) => {
      // Read here is read on Discord: main acknowledges the message shown, as Discord's client does. Every surface
      // re-reads its counts on the event.
      if (markRead(o.ready().db, channelId, messageId)) o.emit({ type: 'channel-read', channelId, messageId });
    },
    markDmRead: (channelId) => {
      const db = o.ready().db;
      const last = dmLastMessageId(db, channelId, o.selfId());
      if (last === undefined) throw new Error('Not a direct message of the account signed in.');
      const newest = newestMessageId(db, channelId);
      if (newest) markRead(db, channelId, newest);
      // Discord's newest, not the newest stored: an unarchived DM acks too.
      const messageId = last ?? newest;
      if (messageId) o.emit({ type: 'channel-read', channelId, messageId });
    },
    upsertGuilds: (guilds) => { archive().upsertGuilds(guilds); },
    upsertChannels: (guildId, channels) => { archive().upsertChannels(guildId, channels); },
    setOptIn: (channelId, on) => setArchiving(channelId, on),
    optedInChannels: () => archive().optedInChannels(o.selfId()),
    syncable: (channelId) => archive().syncable(channelId, o.selfId()),
    upsertThreads: (threads) => {
      const stale = archive().upsertThreads(threads, o.backfillFromMs);
      if (threads.length) o.noteChanged(wholeChannel(''), ['channels']);
      return stale;
    },
    channelInfo: (channelId) => archive().channelInfo(channelId),
    replacePrivateChannels: (selfId, channels, partial) => {
      archive().replacePrivateChannels(selfId, channels, partial, Date.now());
      o.noteChanged(wholeChannel(''), ['channels']);
    },
    privateChannel: (channelId) => privateChannelFacts(o.ready().db, channelId, o.selfId()),
    dmWith: (userId) => openDmWith(o.ready().db, userId, o.selfId()),
    setChannelPolicy: (channelId, policy) => {
      archive().setChannelPolicy(channelId, policy);
      o.emit({ type: 'opt-in-changed' }); // the channel list shows the policy
      if (policy.textTier !== undefined) void o.applyTextTier();
      if (policy.hideInPrivacy !== undefined) o.emit({ type: 'privacy-changed' });
    },
    setGuildHideInPrivacy: (guildId, on) => {
      archive().setGuildHideInPrivacy(guildId, on);
      o.emit({ type: 'privacy-changed' });
    },
    privacyScope: () => privacyScope(o.ready().db),
    filterSavedMessages: (items, ids) => filterSavedMessages(o.ready().db, items, ids),
    savedTargetVisible: (target) => savedTargetVisible(o.ready().db, target),
    savedWritableChannels: async (accountId) => {
      if (o.selfId() !== accountId) return [];
      const rows = await savedWritableChannelsAsync(o.ready().db, accountId);
      return o.selfId() === accountId ? rows : [];
    },
    // Main sends fetched pages here (the startup re-check), never gateway events.
    ingestMessages: (messages) => {
      const a = archive();
      const owner = o.selfId();
      return a.ingestMessagesBatched(messages, ARRIVAL.sync, () => o.ready().archive === a && o.selfId() === owner);
    },
    applyGatewayEvent: (t, d) => applyGatewayEvent(archive(), t, d, gatewayDeps),
    applyDmWrite: (accountId, t, d, archiving) => {
      // Core takes calls in order: a READY for another account, seen first, has already named it here.
      if (o.selfId() !== accountId) return false;
      applyGatewayEvent(archive(), t, d, { ...gatewayDeps, selfId: () => accountId });
      // In the same call as the store: no MESSAGE_CREATE for it is applied in between to auto-archive it.
      if (archiving !== undefined) setArchiving((d as { id: string }).id, archiving);
      return true;
    },
    privateChannelIds: () => privateChannelIds(o.ready().db),
    replaceGuildRoles: (guildId, roles) => {
      archive().applyRoleChange({ kind: 'replace', guildId, roles });
    },
    applyAccessFacts: (f) => {
      // A change to who can see a channel reports itself, as name data does (nameWrites.ts).
      applyAccessFacts(o.ready().db, f, Date.now());
    },
    putReadStates: (counts, scope) => {
      const db = o.ready().db;
      putReadStates(db, counts, scope);
      // READY's replace every channel's: the list is read again. Others patch rows in place, never for a hidden channel.
      if (scope !== 'merge') return o.noteChanged(wholeChannel(''), ['channels']);
      const visible = visibleChannelIds(db, counts.map((c) => c.channelId));
      const states = counts.filter((c) => visible.has(c.channelId));
      if (states.length) o.emit({ type: 'read-states-changed', states });
    },
    putGuildOrder: (guildIds) => {
      if (putGuildOrder(o.ready().db, guildIds)) o.noteChanged(wholeChannel(''), ['channels']);
    },
    applyOwnSend: (m) => {
      const { db, archive: a } = o.ready();
      a.reportChangesWith(o.noteChanged);
      // Gateway MESSAGE_CREATE beat the POST response: keep the stored row so omitted keys (reactions) aren't cleared.
      if (db.prepare('SELECT 1 FROM messages WHERE id = ?').get(m.id)) return;
      if (a.channelInfo(m.channel_id)?.guildId === DM_GUILD_ID) {
        const touch = a.touchChannel(m.channel_id, m.id);
        if (touch.rose) gatewayDeps.dmActivity(m.channel_id, m.id);
        if (touch.reopened) o.noteChanged(wholeChannel(''), ['channels']);
        const since = gatewayDeps.autoArchiveSinceMs();
        if (since !== null && snowflakeToMs(m.id) > since && a.autoArchive(m.channel_id, gatewayDeps.selfId())) gatewayDeps.optedIn(m.channel_id);
      }
      a.ingestMessages([m], ARRIVAL.gateway);
    },
    applyOwnEdit: (u) => {
      const a = archive();
      if (a.isOptedIn(u.channel_id)) a.applyUpdate(u);
    },
    applyOwnDelete: (r) => {
      if (archive().markDeleted(r.channelId, r.messageId, Date.now())) {
        o.noteChanged(changedMessages(r.channelId, [r.messageId]), ['deletes'], { day: utcDay(snowflakeToMs(r.messageId)), live: true });
      }
    },
    applyOwnReaction: (r) => {
      const self = o.selfId();
      const event = { channel_id: r.channelId, message_id: r.messageId, emoji: r.emoji, user_id: self ?? undefined };
      // Unknown self: the gateway's copy applies it alone.
      if (self && archive().applyReaction(r.add ? 'MESSAGE_REACTION_ADD' : 'MESSAGE_REACTION_REMOVE', event, self)) noteMessageChanges(o.ready().db, o.noteChanged, r.channelId, ['reactions'], [r.messageId], true);
    },
    applyOwnPollVote: (v) => {
      if (archive().applyOwnPollVote(v)) noteMessageChanges(o.ready().db, o.noteChanged, v.channelId, ['polls'], [v.messageId], true);
    },
    syncState: (channelId) => syncStateAsync(o.ready().db, channelId),
    reconcileDeletes: (channelId, seenIds, fromId, throughId) => {
      const at = Date.now();
      const n = archive().reconcileDeletes(channelId, seenIds, fromId, throughId, at);
      if (n) {
        const ids = o.ready().db.prepare('SELECT id FROM messages WHERE channel_id = ? AND deleted_at = ?').pluck().all(channelId, at) as string[];
        noteMessageChanges(o.ready().db, o.noteChanged, channelId, ['deletes'], ids);
      }
      return n;
    },
    newestStoredId: (channelId) => newestMessageId(o.ready().db, channelId),
    messagePage: (q) => messagePageAsync(o.ready().db, q),
    messageWindow: (q) => {
      const db = o.ready().db;
      return messageWindowAsync(db, q, undefined, q.includeChannel ? directoryRead(db) : undefined);
    },
    messageById: (messageId) => messagesByIds(o.ready().db, [messageId])[0] ?? null,
    messagesByIds: (messageIds) => messagesByIds(o.ready().db, messageIds),
    ingestSyncPage: (channelId, page, direction, reachedEnd) => {
      const a = archive();
      return a.ingestSyncPageBatched(channelId, page, direction, reachedEnd, o.selfId, () => o.ready().archive === a);
    },
  };
}
