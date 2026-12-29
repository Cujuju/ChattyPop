// Typed renderer/main/core API contracts re-export shared data types and renderer interfaces from one import.
import type { PluginCallResult } from './pluginCall';
import type { JevLinkScore, LinkScore } from './conversationScore';
import type { FreeResult, ReplaceStored, StoredAttachmentFile } from './types/attachmentStore';
export * from './types/attachmentStore';
import type { SavedMessage, SavedTarget, SavedVisible, SavedChannelAccess } from './savedMessages';
import type { Audience } from './pluginChannels';
import type { UsedCommand } from './commands';
import type { OwnerMessageRef, OwnerReaction, UsedEmoji } from './compose';
import type { OwnerPollVote } from './polls';
import type { RawChannel, RawGuild, RawMessage, RawMessageUpdate, RawPrivateChannel, RawRole, RawThread, RawUser } from './discord';
import type { PrivateChannelFacts } from './dms';
import type { OpenRouterKeyBalance, OpenRouterKeyEntry, OpenRouterKeyInfo } from './openrouter';
import type { PluginInfo, PluginRange } from './plugins';
import type { SearchSort } from './searchQuery';
import type { AbsentPlugin } from './pluginRestore';
import type { JevQueryOverrides, JevRerunRequest, JevRerunResult } from './jevQueries';
import type { ProviderId } from './settings';
import type { Rule, RuleInput, RulePreview, RuleRun, RuleSpec } from './rules';
import type { CustomJevQuestion, JevQuestionSpec } from './jevQuestion';
import type { JevSpend } from './jevSpend';
import type {
  AppUsage,
  JevAskResult,
  JevCheckResult,
  JevRangeAsk,
  JevStatus,
  PlanUsageWindow,
  ProviderStatus,
} from './types/ai';
import type { ArchivedBot, ArchiveEmoji, ArchiveMessage, ChannelInfo, ConversationMark, ConversationView, ChannelPolicy, CoreStatus, DirectoryGuild, IngestResult, MessagePageQuery, MessageWindow, PendingAttachment, AttachmentSource, PendingEmoji, PrivacyScope, ReadStateCount, ReadStateScope, SearchHit, SyncState, UnreadBoundary, UnreadMark, UnreadSnapshot } from './types/archive';
import type { MentionCandidate, PersonMatch, PersonName, PersonProfile } from './types/people';
import type { DiscordProfile, FetchedProfile, MutualFriends, ReactionUsers } from './types/discordProfile';
import type { ArchivedGatewayEvent } from './types/ipc';
import type { ChannelSample, ChannelSuggestion } from './types/storage';
import type { AccessFacts } from './permissions';

export * from './types/ai';
export * from './types/archive';
export * from './types/discordProfile';
export * from './types/ipc';
export * from './types/people';
export * from './types/storage';
export * from './rendererApi';

/** Resolved result type of a core method (sync or async). */
export type CoreResult<M extends CoreMethod> = Awaited<ReturnType<CoreMethods[M]>>;

/** Requests the core process answers. Keys are method names; results may be async. */
export interface CoreMethods {
  /** `refresh` re-lists models instead of using this session's cache. */
  aiStatus(refresh?: boolean): Promise<ProviderStatus[]>;
  aiPlanUsage(id: ProviderId): Promise<PlanUsageWindow[] | null>;
  /** Starts a linked sign-in; progress arrives as account-link events. */
  linkProviderAccount(id: ProviderId): void;
  submitAccountLinkCode(id: ProviderId, code: string): void;
  cancelAccountLink(id: ProviderId): void;
  /** ChattyPop's AI runs with a provider since a time, and their tokens (cache hits cost nothing and aren't counted). */
  aiUsageSince(id: ProviderId, sinceTs: number): AppUsage;
  /** Main hands core every OpenRouter key (with secrets) at startup and after each change. Never exposed to the renderer. */
  setOpenRouterKeys(keys: OpenRouterKeyEntry[]): void;
  /** Stored keys and their routing, without secrets. */
  openRouterKeys(): OpenRouterKeyInfo[];
  /** Each key's cap and spend from OpenRouter, by key id; `error` when it couldn't be read. */
  openRouterBalances(): Promise<Record<string, OpenRouterKeyBalance | { error: string }>>;
  /** Main hands core the TypeSafe key (direct Jev) at startup and after each change; null = none. Never exposed to the renderer. */
  setTypeSafeKey(key: string | null): void;
  /** Main hands core stored provider API keys at startup and after changes. Never exposed to the renderer. */
  setProviderApiKeys(keys: Record<ProviderId, string>): void;
  /** Main hands core the proxy's client key at startup and after each change; null = none. Never exposed to the renderer. */
  setProxyKey(key: string | null): void;
  /** Last characters of the stored proxy client key; null when none is stored. */
  aiProxyKeyHint(): string | null;
  /** Main asks the provider to check a pasted key before storage. Never exposed to the renderer. */
  checkProviderApiKey(id: ProviderId, key: string): Promise<void>;
  jevStatus(): JevStatus;
  /** What Jev has cost, and the measured rate projections use. */
  jevSpend(): JevSpend;
  /** The standard checks, class labels, rules' own Jev questions and an optional ad-hoc question on one message. */
  jevCheckMessage(messageId: string, ask: JevQuestionSpec | null): Promise<JevCheckResult>;
  /** Custom Jev call: the owner's question about each of a channel's latest messages, ranked. */
  jevAskRange(ask: JevRangeAsk): Promise<JevAskResult>;
  /** The owner's edits to built-in Jev queries, by query id (Settings → Jev → Queries). */
  jevQueryOverrides(): JevQueryOverrides;
  /** Saves query edits; null restores defaults. Rejects incompatible answer contracts. */
  setJevQuery(id: string, q: CustomJevQuestion | null): void;
  /** Counts messages eligible for per-message query reruns. */
  jevRerunCount(req: JevRerunRequest): number;
  /** Re-asks a per-message query about past messages and acts on the answers as for new ones. */
  jevRerun(req: JevRerunRequest): Promise<JevRerunResult>;

  /** Main tells core who the signed-in Discord user is, for "aimed at you" alerts and plugins (CoreContext identity.onSelf). */
  setSelf(user: RawUser): void;
  /** Signed-in Discord id, or null before main reports it. Changes emit self-changed. */
  selfId(): string | null;
  /** Main tells core the sync queue drained: the archive is current, so window actions may run. */
  syncSettled(): void;
  /** End of the previous app session: the default "since you were last here" boundary. */
  lastSeenAt(): number;
  status(): Promise<CoreStatus>;
  /** JSON value stored under `key`, or undefined. */
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): void;
  /** Changes one personal spoiler mark against the archive's latest marks and returns the stored list. */
  setLocalSpoiler(key: string, marked: boolean): string[];
  directory(): Promise<DirectoryGuild[]>;
  /** Whether notices about these channels are muted (Settings → Notifications): there is one and every one is, whatever privacy mode hides. */
  allMuted(channelIds: readonly string[]): boolean;
  /** Unread results contain count/first or null. sinceId replaces Archive bounds; localReadId ignores own acknowledgment echoes while later Discord reads still clear banners. */
  channelUnread(channelId: string, since?: string | UnreadBoundary, localReadId?: string): UnreadMark | null;
  /** Opening unread count and its boundary before bot filtering, so changing the selection can recount the banner. */
  channelUnreadSnapshot(channelId: string): UnreadSnapshot;
  /** Bots seen in visible archived channels, including history kept after archiving was stopped. */
  archivedBots(): Promise<ArchivedBot[]>;
  /**
   * The Archive showed `messageId`, the newest message on screen: moves the channel's read mark up to it (never back) and,
   * when it moved, acknowledges it on Discord ('channel-read').
   */
  markChannelRead(channelId: string, messageId: string): void;
  /** Marks a DM of the account signed in read, here and on Discord, up to Discord's newest message in it. */
  markDmRead(channelId: string): void;
  upsertGuilds(guilds: RawGuild[]): void;
  upsertChannels(guildId: string, channels: RawChannel[]): void;
  /** Archives/stops channels; stopped DMs become auto-archive declines. DM archiving requires ownership and excludes requests/left groups. */
  setOptIn(channelId: string, on: boolean): void;
  /** Archived channels sync keeps current: a DM only when it is the signed-in account's and not a group left. */
  optedInChannels(): string[];
  /** Whether sync still keeps a channel or thread current (as optedInChannels): checked before each page. */
  syncable(channelId: string): boolean;
  /** Stores threads of archived channels; returns those with messages left to sync. */
  upsertThreads(threads: RawThread[]): string[];
  /**
   * `selfId`'s DMs and group DMs as READY lists them, under the Direct messages group. Unless `partial`, that account's
   * DMs missing from the list are closed, never deleted.
   */
  replacePrivateChannels(selfId: string, channels: RawPrivateChannel[], partial: boolean): void;
  /** A DM or group DM of the signed-in account, as a write checks it; null for any other channel. */
  privateChannel(channelId: string): PrivateChannelFacts | null;
  /** The signed-in account's open one-to-one DM with a person; null when there is none. */
  dmWith(userId: string): string | null;
  /** Merges DM responses under accountId, skipping changed accounts. Applies new-conversation archive choices atomically before auto-archive can run. */
  applyDmWrite(accountId: string, t: Extract<ArchivedGatewayEvent, `CHANNEL_${string}`>, d: unknown, archive?: boolean): boolean;
  /** Every private channel stored, of any account: a DM write tells a channel it made from one held before. */
  privateChannelIds(): string[];
  /** Scores sampled channels against the owner's rules with Jev. */
  suggestChannels(samples: ChannelSample[]): Promise<ChannelSuggestion[]>;
  /** Imports DiscordChatExporter JSON files; their channels become archived. */
  channelInfo(channelId: string): ChannelInfo | null;
  setChannelPolicy(channelId: string, policy: ChannelPolicy): void;
  /** Marks a server private: hidden, with all its channels, while privacy mode is on. */
  setGuildHideInPrivacy(guildId: string, on: boolean): void;
  privacyScope(): PrivacyScope;
  /** Main-only filtering of native saved-message summaries through the archive's privacy scope. */
  filterSavedMessages(items: SavedMessage[], bookmarkIds: string[]): SavedVisible;
  savedTargetVisible(target: SavedTarget): boolean;
  savedWritableChannels(accountId: string): Promise<SavedChannelAccess[]>;
  /** Encrypts the database with `key`, or decrypts it (null). Main stores the key; core never persists it. */
  setEncryption(key: string | null): void;
  /** Main-only: the database file's encryption, read from disk now. Throws when the read fails. */
  archiveEncryption(): ArchiveEncryption;
  /** Checkpoints/closes the database for copying. Subsequent calls fail until restart. */
  closeArchive(): Promise<void>;
  /** SQLite quick_check: 'ok', or the first problem found. */
  integrityCheck(): string;
  plugins(): PluginInfo[];
  setPluginEnabled(id: string, on: boolean): Promise<void>;
  /** Unloads every plugin and loads the plugins folder again. */
  reloadPlugins(): Promise<void>;
  /** Plugins whose data the archive and profile hold but that aren't loaded (first-start restore); once the plugins folder has loaded. */
  absentPlugins(): Promise<AbsentPlugin[]>;
  /** Runs a plugin command; resolves with the text it returned, if any. */
  runPluginCommand(pluginId: string, commandId: string, range: PluginRange): Promise<string | null>;
  /** Transports stamp plugin-call origins; callers cannot choose them. Core enforces declared audiences. */
  cancelPluginCall(origin: Audience, pluginId: string, id: string): void;
  pluginCall(origin: Audience, pluginId: string, name: string, args: unknown[], request?: import('./readPriority').PluginCallRequest): Promise<PluginCallResult>;
  ingestMessages(messages: RawMessage[]): Promise<IngestResult>;
  /** A gateway dispatch observed by the passive tap; core keeps only what it archives. */
  applyGatewayEvent(t: ArchivedGatewayEvent, d: unknown): void;
  /** A server's whole role list, as main reads it from READY and GUILD_CREATE (too large to forward whole). */
  replaceGuildRoles(guildId: string, roles: RawRole[]): void;
  /** Server owners, channel overwrites and the owner's roles, as main reads them from the gateway (READY is too large to forward). */
  applyAccessFacts(f: AccessFacts): void;
  /** The owner's server order in Discord's sidebar, top first; servers it leaves out (ones left, still archived) sort after it, by name. */
  putGuildOrder(guildIds: string[]): void;
  /** Discord's unread mention counts as main keeps them, landing as `scope` says. */
  putReadStates(counts: ReadStateCount[], scope: ReadStateScope): void;
  /** Main posted the owner's message on Discord: stored before the gateway echo (which then merges cleanly). */
  applyOwnSend(m: RawMessage): void;
  /** Main edited the owner's message on Discord: applied before the gateway echo (which then changes nothing). */
  applyOwnEdit(m: RawMessageUpdate): void;
  /** Main deleted the owner's message on Discord: soft-deleted before the gateway echo. */
  applyOwnDelete(r: OwnerMessageRef): void;
  /** Main added or removed the owner's reaction on Discord: the archive shows it before the gateway echo (which then changes nothing). */
  applyOwnReaction(r: OwnerReaction): void;
  /** The owner's poll vote, applied to the archive before the call resolves. */
  applyOwnPollVote(v: OwnerPollVote): void;
  syncState(channelId: string): Promise<SyncState>;
  /** Marks deleted every stored message of the channel from `fromId` through `throughId` that a fresh fetch no longer returned; returns how many. */
  reconcileDeletes(channelId: string, seenIds: string[], fromId: string, throughId: string): number;
  /** The channel's newest stored message, deleted ones included; null when none is stored. */
  newestStoredId(channelId: string): string | null;
  messagePage(q: MessagePageQuery): Promise<ArchiveMessage[]>;
  messageWindow(q: MessagePageQuery & { includeChannel?: boolean }): Promise<MessageWindow>;
  /** One archived message as the Archive shows it; null when not archived or hidden by privacy mode. */
  messageById(messageId: string): ArchiveMessage | null;
  /** Archived messages by id, as the Archive shows them, in no set order; ids not archived or hidden by privacy mode are left out. */
  messagesByIds(messageIds: string[]): ArchiveMessage[];
  /**
   * The first `limit` matches in `sort` order, read off the core thread. A newer search under the same `caller` key
   * (one per window) cancels this one, which then rejects.
   */
  searchMessages(text: string, limit: number, sort: SearchSort, caller: string): Promise<SearchHit[]>;
  /** One person's footprint in the archive; null when the archive has never seen them. */
  personProfile(userId: string): Promise<PersonProfile | null>;
  /** The last Discord profile of a person, as seen in a server (null outside one); null before the first fetch. */
  discordProfile(userId: string, guildId: string | null): DiscordProfile | null;
  /** Main fetched a profile from Discord: cache it (and the names it carries); returns it as the Person window shows it. */
  storeDiscordProfile(f: FetchedProfile): DiscordProfile;
  mutualFriends(userId: string): MutualFriends | null;
  storeMutualFriends(userId: string, friends: RawUser[], fetchedAt: number): MutualFriends;
  /** Who reacted with an emoji (a custom emoji's id, else the emoji); null before the first fetch. */
  reactors(messageId: string, emojiKey: string): ReactionUsers | null;
  storeReactors(messageId: string, emojiKey: string, users: RawUser[], count: number, fetchedAt: number): ReactionUsers;
  /** Users Discord listed, stored as people, in its order. */
  storeUsers(users: RawUser[]): PersonMatch[];
  /** People whose name, username or a server nickname contains `query`: a name or username starting with it first, then by name. */
  findPeople(query: string, limit: number): PersonMatch[];
  /**
   * People a `from:` in the search `query` can find: those who posted where its `in:` and `server:` terms look (anywhere
   * without them), whose name contains `name` (all when empty). A name starting with it first, then those who posted in
   * the shown channel's server, then the most active.
   */
  findSearchAuthors(name: string, query: string, shownChannelId: string | null, limit: number): PersonMatch[];
  /** Mention autocomplete returns eligible people, permitted everyone/here, then roles within one limit. */
  mentionCandidates(channelId: string, query: string, limit: number): MentionCandidate[];
  /** The owner as the author of a message they post in the channel (name, avatar and style there); null before the archive knows them. */
  ownAuthor(channelId: string): ArchiveMessage['author'] | null;
  /** Whether the owner has Manage Messages in the channel (Discord's spoiler setting "On servers I moderate"). */
  ownerModerates(channelId: string): boolean;
  /** The owner's roles by server id (whether a message pings them: shared/pings.ts); empty before the owner is known. */
  ownRoles(): Record<string, string[]>;
  /** These people as pickers name them; unknown ids are left out. */
  peopleByIds(ids: string[]): PersonMatch[];
  /** How these people's names show in a channel (null: no place), as Discord draws them there; unknown ids are left out. */
  personNames(ids: string[], channelId: string | null): PersonName[];
  /** The conversation and unlinked messages between shown members; `nearby` also adds later root-channel messages within reach. */
  conversation(messageId: string, options?: { nearby?: boolean }): ConversationView;
  /** The owner marks a message in the conversation of `conversationOf` (null clears the mark); its links are redone in the background. */
  conversationMark(messageId: string, conversationOf: string, mark: ConversationMark | null): void;
  /** Diagnostics: how well conversation links recover Discord replies hidden from the rules, over `channelIds` (default: all). */
  conversationLinkScore(channelIds?: string[]): Promise<LinkScore>;
  /** Diagnostics: Jev against the chooser on held-out replies, `perBand` per chooser-confidence band; `release` asks another Jev release (asks Jev: costs cents). */
  conversationJevScore(perBand?: number, release?: string): Promise<JevLinkScore>;
  /** The signed-in user's most-used emoji in their archived messages, most used first; empty before READY names them. */
  ownEmoji(limit: number): UsedEmoji[] | Promise<UsedEmoji[]>;
  /** The signed-in user's most-used reactions in the archive, most used first. */
  ownReactions(limit: number): Promise<ArchiveEmoji[]>;
  /** The signed-in user's most-used slash commands in apps' archived replies, most used first; empty before READY names them. */
  ownCommands(limit: number): Promise<UsedCommand[]>;
  /** Search hits through the active plugins' rankers (ctx.search.rerank); null when none changed them, so the full-text order stands. */
  rankSearch(text: string, hits: SearchHit[]): Promise<SearchHit[] | null>;
  /** The owner's rules, in run order. */
  rules(): Rule[];
  /** Main reports successful automatic message sends, independent of rule and plugin lifetimes. */
  recordAutomaticPost(messageId: string): void;
  claimAutomaticPost(): void;
  automaticPostsThisHour(): { attempts: number; posted: number };
  /** Throws with a message for the editor. Returns the new rule's id. */
  createRule(input: RuleInput): number;
  updateRule(id: number, input: RuleInput): void;
  deleteRule(id: number): void;
  /** Lists the rules under a named group in Settings → Rules; null or blank = ungrouped. */
  setRuleGroup(ids: number[], group: string | null): void;
  /** A rule's latest runs, newest first. */
  ruleRuns(ruleId: number, limit: number): RuleRun[];
  /** A draft rule's conditions checked on recent archived messages in its Where. */
  rulePreview(spec: RuleSpec): RulePreview;
  pendingAttachments(limit: number): PendingAttachment[];
  /** Stored attachments still on Discord that may be videos, for keeping their stills. */
  archivedVideos(): PendingAttachment[];
  /** Where an attachment is fetched from (a video's poster); null once it or its message left Discord. */
  attachmentSource(id: string): AttachmentSource | null;
  /** Whether a message is stored, including messages hidden by privacy mode. */
  messageExists(messageId: string): boolean;
  /** `storedExt`: the extension of the store's one file for this content when it differs from the filename's, else null. */
  attachmentStored(id: string, sha256: string, bytes: number, storedExt: string | null): void;
  freeAttachments(ids: string[]): FreeResult;
  attachmentRecompressed(r: ReplaceStored): { savedBytes: number };
  storedFile(id: string): StoredAttachmentFile | null;
  /** `retryable`: a later attempt may succeed (network, server, disk); false when Discord refused or no longer has the file. */
  attachmentFailed(id: string, error: string, retryable: boolean): void;
  /** When the earliest delayed download retry is due (ms); null when none waits. */
  nextAttachmentRetry(): number | null;
  pendingEmojis(limit: number): PendingEmoji[];
  /** `error` null = stored. */
  emojiDone(id: string, error: string | null): void;
  /** Commits a sync page in bounded slices with matching cursor progress; null once sync no longer keeps the channel (earlier slices remain committed). */
  ingestSyncPage(channelId: string, page: RawMessage[], direction: 'newer' | 'older', reachedEnd: boolean): Promise<IngestResult | null>;
}

export type CoreMethod = keyof CoreMethods;

/** A database file as read from disk: no file with pages yet (`absent`), or whether a keyless read fails. */
export type ArchiveEncryption = 'absent' | 'plaintext' | 'encrypted';
