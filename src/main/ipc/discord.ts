import { ipcMain, type BrowserWindow, type Session } from 'electron';
import { fetchPollVoters, votePollAsOwner } from '../discord/polls';
import type { PollVoters } from '@shared/polls';
import { handleMain } from './mainCalls';
import { MAIN_INVOKE } from '@shared/contract';
import type { CommandChoice, CommandIndex, GuildRole, InteractionOutcome } from '@shared/commands';
import { uploadLimitBytes, type ExpressionCatalog } from '@shared/compose';
import type { DiscordProfile, MutualFriends, ReactionUsers } from '@shared/types/discordProfile';
import { DM_GUILD_ID, isReactionEmoji, snowflakeArg } from '@shared/discord';
import { normalizeSyncedChatChange } from '@shared/chatSettings';
import { errorMessage } from '@shared/errors';
import type { AttachmentDownloader } from '../media/attachmentDownloader';
import type { CoreClient } from '../coreClient';
import { diag } from '../diagnostics';
import { requireWrittenAs, type OwnerSession } from '../discord/ownerSession';
import { OwnerTyping } from '../discord/ownTyping';
import type { GatewayDirectory } from '../discord/directory';
import { fetchDiscordCustomTheme } from '../discord/appearance';
import type { AccountChatSettings } from '../discord/chatSettings';
import type { DiscordClient } from '../discord/client';
import { CommandIndexes } from '../discord/commandIndex';
import type { HeaderCapture } from '../discord/capture';
import { searchGifs } from '../discord/gifs';
import { fetchMutualFriends, fetchProfile, fetchReactors, FriendIndex } from '../discord/profiles';
import type { GuildEmojiIndex } from '../discord/guildEmojis';
import { DiscordEmojiPickerData } from '../discord/emojiPickerData';
import { EmojiSources } from '../discord/emojiSource';
import type { EmojiFavoriteChange, EmojiSource, FavoriteEmoji } from '@shared/emoji';
import type { ReadStates } from '../discord/readStates';
import { Interactions } from '../discord/interactions';
import { probeDiscord, trackRecentMessageEvents } from '../discord/probe';
import { MemberRequests } from '../discord/memberRequests';
import { GuildRoleIndex } from '../discord/roles';
import { createThread, deleteOwnerMessage, editOwnerMessage, forwardAsOwner, reactAsOwner, sendDirect, sendOwnerMessage } from '../discord/send';
import { GuildStickerIndex, StickerPacks } from '../discord/stickers';
import { GuildTiers } from '../discord/guildTiers';
import { Uploads } from '../discord/uploads';
import type { DiscordView } from '../discordView';
import type { SyncService } from '../sync/syncService';
import { PHONE_DISCORD_METHODS } from '@shared/phone';
import type { DiscordCalls } from '../phone/hub';
import { gatePosting, postingClient, type PostingGate } from '../plugins/posting';
import { registerDmHandlers } from './dms';
import { ScheduledGate } from '../discord/scheduledAvailability';
import { ScheduledMessages } from '../discord/scheduledMessages';
import { SavedMessages } from '../discord/savedMessages';
import { SavedAccess } from '../discord/savedAccess';
import type { AppEvent } from '@shared/contract';

/** Channel kinds a suggestion samples: text and announcement channels (not DMs, threads or forums). */
const SUGGESTABLE_KINDS = new Set([0, 5]);

export interface DiscordDeps {
  attachments?: Pick<AttachmentDownloader, 'uploadCopy' | 'acceptUploads' | 'discardCopies'>;
  emit(event: AppEvent): void;
  win: BrowserWindow;
  core: CoreClient;
  sync: SyncService;
  /** DiscordApi.prompt: every request here is one the owner made, so none is held back. */
  owner: DiscordClient;
  capture: HeaderCapture;
  /** The signed-in account (ownerSession.ts), built before any other gateway reader. */
  session: OwnerSession;
  discord: DiscordView;
  emojiIndex: GuildEmojiIndex;
  /** Discord's answer to a DM mute reaches the read states. */
  readStates: Pick<ReadStates, 'settingsChanged'>;
  /** Posting calls (@shared/posting) refuse while it is locked. */
  posting: PostingGate;
  /** The embedded client's session: uploads to Discord's attachment store go through it. */
  discordSession: Session;
  /** The account's chat settings: writes go through it, one at a time. */
  chatSettings: Pick<AccountChatSettings, 'write'>;
  /** Servers and channels from the client's gateway. */
  directory: Pick<GatewayDirectory, 'guildList' | 'channelsOf'> & Partial<Pick<GatewayDirectory, 'guildOf'>>;
}

/** A Unicode emoji's name as Discord's favorites store it (its shortcode, as "thumbsup" or "+1"). */
const UNICODE_EMOJI_NAME = /^[\w+-]+$/;

function favoriteChangeArg(v: unknown): EmojiFavoriteChange {
  const c = v as { emoji?: { id?: unknown; names?: unknown }; favorite?: unknown } | null;
  if (typeof c?.favorite !== 'boolean' || !c.emoji) throw new Error('Not a favorite change.');
  const names = c.emoji.names;
  const emoji: FavoriteEmoji | null = c.emoji.id !== undefined
    ? { id: snowflakeArg(c.emoji.id, 'emoji') }
    : Array.isArray(names) && names.length && names.every((n) => typeof n === 'string' && UNICODE_EMOJI_NAME.test(n)) ? { names: names as string[] } : null;
  if (!emoji) throw new Error('Not a favorite emoji.');
  return { emoji, favorite: c.favorite };
}

/** Validates renderer Discord ids and synchronously attaches gateway listeners during window creation. Returns equally gated calls for the phone. */
export function registerDiscordHandlers(d: DiscordDeps): DiscordCalls {
  const { discord: channels } = MAIN_INVOKE;
  handleMain(channels.refreshDirectory, (guildId: unknown) =>
    d.sync.refreshDirectory(guildId === undefined || guildId === DM_GUILD_ID ? guildId : snowflakeArg(guildId, 'server')),
  );
  // Posting calls' requests go through `poster`, which checks the lock before every attempt; reactions and reads don't.
  const poster = postingClient(d.owner, d.posting);
  // Every call below is an owner action: its writes go as the account proven when it was asked, or not at all.
  const session = d.session;
  const savedAccess = new SavedAccess(d.discord.tap, session, d.directory, d.core);
  const saved = new SavedMessages({ client: poster, capture: d.capture, tap: d.discord.tap, owner: session,
    filter: (items, ids) => d.core.call('filterSavedMessages', items, ids),
    visible: (target) => d.core.call('savedTargetVisible', target), writable: (accountId) => savedAccess.channels(accountId), emit: d.emit });
  d.core.on('event', (e) => { if (e.type === 'privacy-changed') saved.privacyChanged(); });
  const savedMessages = (refresh?: unknown) => saved.index(refresh);
  const savedBookmarks = (page: unknown) => saved.bookmarks(page);
  const saveMessage = (message: unknown) => saved.save(message);
  const removeSavedMessage = (message: unknown) => saved.remove(message);
  /** A write the sender kept across calls goes only as the account it names (requireWrittenAs): every step of its job is checked. */
  const writtenAs = (v: unknown): void => requireWrittenAs((v as { accountId?: unknown } | null)?.accountId);
  const tiers = new GuildTiers(d.discord.tap);
  /** Resolve channel → guild from the gateway directory in memory first, avoiding a core IPC round-trip on cache hit. */
  const guildOfChannel = (channelId: string): string | null =>
    d.directory.guildOf
      ? d.directory.guildOf(channelId)
      : (d.directory.guildList().find((g) => d.directory.channelsOf(g.id)?.some((c) => c.id === channelId))?.id ?? null);
  /** The larger of the plan and server Boost limits; DMs and unknown channels use the plan limit. */
  const limitFor = async (channelId: string): Promise<number> => {
    const guildId = guildOfChannel(channelId) ?? (await d.core.call('channelInfo', channelId))?.guildId;
    return uploadLimitBytes(session.premiumType, guildId && guildId !== DM_GUILD_ID ? tiers.tier(guildId) : null);
  };
  const uploads = new Uploads(d.discordSession, limitFor, d.attachments);
  session.onChanged(() => uploads.discardCopies());
  const scheduledGate = new ScheduledGate(d.discord.tap, session);
  const scheduled = new ScheduledMessages(poster, () => scheduledGate.account, uploads);
  const scheduledCalls = {
    scheduledAvailability: async (channelId: unknown) => scheduled.availability(channelId),
    scheduledMessages: () => scheduled.list(),
    createScheduled: async (m: unknown) => {
      writtenAs(m);
      return scheduled.create(m);
    },
    updateScheduled: (u: unknown) => scheduled.update(u),
    cancelScheduled: (id: unknown) => scheduled.remove(id), sendScheduledNow: (id: unknown) => scheduled.remove(id, true),
  };
  // The outbox may send it after a reload or reconnect: only as the account it was written as.
  const send = async (m: unknown): ReturnType<typeof sendOwnerMessage> => {
    writtenAs(m);
    const posted = await sendOwnerMessage(poster, m, uploads);
    // Feed the accepted message into core immediately (non-blocking) so other windows, edits and reactions don't wait for the gateway echo.
    if (posted.message?.id && posted.message?.channel_id) d.core.tell?.('applyOwnSend', posted.message);
    return posted;
  };
  const uploadLimit = (channelId: unknown): Promise<number> => limitFor(snowflakeArg(channelId, 'channel'));
  const prepareUploads = (channelId: unknown, files: unknown, accountId: unknown) => uploads.prepare(poster, channelId, files, accountId);
  const uploadChunk = (token: unknown, offset: unknown, bytes: unknown): Promise<void> => uploads.chunk(token, offset, bytes);
  const finishUpload = (token: unknown): Promise<void> => uploads.finish(token);
  const gifs = (query: unknown): ReturnType<typeof searchGifs> => searchGifs(d.owner, d.capture, query);
  const edit = async (e: unknown): Promise<void> => {
    const updated = await editOwnerMessage(poster, e);
    if (updated?.id && updated?.channel_id) await d.core.call('applyOwnEdit', updated);
  };
  const deleteMessage = async (m: unknown): Promise<void> => {
    await d.core.call('applyOwnDelete', await deleteOwnerMessage(poster, m));
  };
  // A forward's note goes as its own send: both steps go only as the account the forward was started as.
  const forward = async (f: unknown): Promise<void> => {
    writtenAs(f);
    const sent = await forwardAsOwner(poster, f);
    if (sent.message?.id && sent.message?.channel_id) d.core.tell?.('applyOwnSend', sent.message);
  };
  // The archive takes the reaction before this resolves, so the renderer's refresh shows it.
  const react = async (r: unknown): Promise<void> => d.core.call('applyOwnReaction', await reactAsOwner(d.owner, r));
  // A vote is a post (locked as one); the archive takes it before this resolves, as a reaction.
  const votePoll = async (v: unknown): Promise<void> => d.core.call('applyOwnPollVote', await votePollAsOwner(poster, v));
  handleMain(channels.customTheme, () => fetchDiscordCustomTheme(d.owner));
  // The archive's copy of the account's settings holds the change before this resolves.
  const setChatSettings = async (change: unknown): Promise<void> => {
    const valid = normalizeSyncedChatChange(change);
    if (Object.keys(valid).length === 0) throw new Error('Not a chat settings change.');
    await d.chatSettings.write(valid);
  };

  const stickerIndex = new GuildStickerIndex(d.discord.tap);
  const stickerPacks = new StickerPacks();
  const emojiPickerData = new DiscordEmojiPickerData(d.discord.tap, d.owner);
  const expressions = async (guildId: unknown): Promise<ExpressionCatalog> => {
    const targetGuildId = guildId === DM_GUILD_ID ? DM_GUILD_ID : snowflakeArg(guildId, 'server');
    // Fetch all independent sources in a single wave: the server's own emoji/stickers (when not covered by gateway), sticker packs, and picker data.
    const [packs, emojiPicker] = await Promise.all([
      stickerPacks.get(d.owner).catch((err: unknown) => {
        diag('sticker-packs-failed', { message: errorMessage(err) });
        return [];
      }),
      emojiPickerData.get(targetGuildId),
      targetGuildId !== DM_GUILD_ID ? d.emojiIndex.forGuild(d.owner, targetGuildId) : undefined,
      targetGuildId !== DM_GUILD_ID ? stickerIndex.forGuild(d.owner, targetGuildId) : undefined,
    ]);
    return { emojis: d.emojiIndex.all(), stickers: stickerIndex.all(), packs, perks: session.perks, emojiPicker };
  };
  const setEmojiFavorite = (change: unknown): Promise<string[]> => emojiPickerData.setFavorite(favoriteChangeArg(change));
  const emojiSources = new EmojiSources(d.owner, d.emojiIndex, () => d.directory.guildList());
  const emojiSource = (emojiId: unknown): Promise<EmojiSource> => emojiSources.of(snowflakeArg(emojiId, 'emoji'));

  const commandIndexes = new CommandIndexes(d.discord.tap);
  const roleIndex = new GuildRoleIndex(d.discord.tap);
  const interactions = new Interactions(d.discord.tap, poster, session);
  const commands = (channelId: unknown, guildId: unknown): Promise<CommandIndex> =>
    commandIndexes.forChannel(d.owner, snowflakeArg(channelId, 'channel'), guildId === null ? null : snowflakeArg(guildId, 'server'));
  const roles = (guildId: unknown): Promise<GuildRole[]> => roleIndex.forGuild(d.owner, snowflakeArg(guildId, 'server'));
  const runCommand = (run: unknown): Promise<InteractionOutcome> => interactions.runCommand(run);
  const autocomplete = (req: unknown): Promise<CommandChoice[]> => interactions.autocomplete(req);
  const useComponent = (use: unknown): Promise<InteractionOutcome> => interactions.useComponent(use);
  const submitModal = (submit: unknown): Promise<InteractionOutcome> => interactions.submitModal(submit);
  // Passive member enrichment: no socket discovery or additional Discord requests.
  const memberRequests = new MemberRequests();
  const requestMembers = async (guildId: unknown, query: unknown): Promise<void> => {
    if (typeof query !== 'string') throw new Error('Not a member search.');
    await memberRequests.request(snowflakeArg(guildId, 'server'), query);
  };
  const ownTyping = new OwnerTyping(d.discord.tap, session, poster);
  const typing = (channelId: unknown): Promise<void> => ownTyping.typing(snowflakeArg(channelId, 'channel'));
  const startThread = (t: unknown): Promise<void> => createThread(poster, t);
  // Friends from the client's gateway: the profile's Friends Since, and who a group may hold.
  const friends = new FriendIndex(d.discord.tap);
  const dms = registerDmHandlers({ core: d.core, owner: poster, account: session, session, friends, readStates: d.readStates, posting: d.posting });
  const direct = async (m: unknown): Promise<void> => {
    const sent = await sendDirect(poster, (userId) => dms.dmWith(userId), m);
    if (sent.message?.id && sent.message?.channel_id) d.core.tell?.('applyOwnSend', sent.message);
  };
  // Only this server's text channels that aren't archived; samples go straight to Jev and are dropped.
  handleMain(channels.suggestChannels, async (guildId: unknown) => {
    const id = snowflakeArg(guildId, 'server');
    const guild = (await d.core.call('directory')).find((g) => g.id === id);
    const candidates = (guild?.channels ?? []).filter((c) => !c.optedIn && SUGGESTABLE_KINDS.has(c.kind)).map((c) => ({ id: c.id, name: c.name }));
    return d.core.call('suggestChannels', await d.sync.sampleChannels(candidates));
  });
  handleMain(channels.setOptIn, async (channelId: unknown, on: unknown) => {
    const id = snowflakeArg(channelId, 'channel');
    if (typeof on !== 'boolean') throw new Error('Opt in or out.');
    // Core's opt-in-changed names the channel; main syncs it from there (app.ts), as for auto-archive.
    await d.core.call('setOptIn', id, on);
  });

  // Discord's own profile and reactor answers: fetched now, cached by core, returned as core reads them back.
  const profile = async (userId: unknown, guildId: unknown): Promise<DiscordProfile> => {
    const id = snowflakeArg(userId, 'user');
    const fetched = await fetchProfile(d.owner, friends, id, guildId === null ? null : snowflakeArg(guildId, 'server'));
    return d.core.call('storeDiscordProfile', fetched);
  };
  const mutualFriends = async (userId: unknown): Promise<MutualFriends> => {
    const id = snowflakeArg(userId, 'user');
    return d.core.call('storeMutualFriends', id, await fetchMutualFriends(d.owner, id), Date.now());
  };
  const reactors = async (channelId: unknown, messageId: unknown, emoji: unknown, count: unknown): Promise<ReactionUsers> => {
    const msg = snowflakeArg(messageId, 'message');
    if (!isReactionEmoji(emoji)) throw new Error('Not a reaction emoji.');
    if (!Number.isSafeInteger(count) || (count as number) < 0) throw new Error('Not a reaction count.');
    const users = await fetchReactors(d.owner, snowflakeArg(channelId, 'channel'), msg, emoji);
    return d.core.call('storeReactors', msg, emoji.id ?? emoji.name, users, count as number, Date.now());
  };
  const pollVoters = async (channelId: unknown, messageId: unknown, answerId: unknown, after: unknown): Promise<PollVoters> => {
    const { users, next } = await fetchPollVoters(d.owner, channelId, messageId, answerId, after);
    return { people: await d.core.call('storeUsers', users), next };
  };

  const recent = trackRecentMessageEvents(d.discord.tap);
  handleMain(channels.shownChannel, () => d.discord.shownChannel ?? null);
  handleMain(channels.probe, () => probeDiscord(d.capture, d.discord.tap, recent, session, d.directory));
  // One gate for the window's and the phone's calls: posting calls refuse while posting is locked; each is an owner action.
  const calls: DiscordCalls = session.actions(gatePosting(d.posting, { savedMessages, savedBookmarks, saveMessage, removeSavedMessage, send, ...scheduledCalls, uploadLimit, prepareUploads, uploadChunk, finishUpload, edit, deleteMessage, forward, react, gifs, expressions, setEmojiFavorite, emojiSource, commands, runCommand, autocomplete, useComponent, submitModal, roles, requestMembers, typing, createThread: startThread, votePoll, sendDirect: direct, profile, mutualFriends, reactors, pollVoters, setChatSettings }));
  for (const name of PHONE_DISCORD_METHODS) ipcMain.handle(channels[name], (_e, ...args: unknown[]) => calls[name](...args));
  return calls;
}
