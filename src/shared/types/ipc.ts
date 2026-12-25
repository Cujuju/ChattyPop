// Process plumbing: events pushed to the renderer, core request/response envelopes, IPC channel names.
import type { CoreMethod, CoreMethods } from '../contract';
import type { RendererApi } from '../rendererApi';
import type { DesktopState } from '../desktop';
import type { JevSpend } from '../jevSpend';
import type { ReadStateCount } from './archive';
import type { StorageMovePhase } from './storage';
import type { DiscordSessionState, LoginFrame } from '../discordLogin';
import type { OpenRouterKeyEntry } from '../openrouter';

/** What the Archive does with a message it shows for another window: open the composer on it (reply) or edit it in place. */
export const COMPOSE_INTENTS = ['reply', 'edit'] as const;
export type ComposeIntent = (typeof COMPOSE_INTENTS)[number];
export const isComposeIntent = (v: unknown): v is ComposeIntent => (COMPOSE_INTENTS as readonly unknown[]).includes(v);

/** Data invalidated by an archive write. */
export type ArchiveChangeKind = 'messages' | 'edits' | 'deletes' | 'reactions' | 'polls' | 'attachments' | 'links' | 'mentions' | 'names' | 'channels' | 'disk' | 'plugin';

/** Shared by windows, phones and Core plugins; an empty channel id denotes a global change. */
export interface ArchiveChange {
  changes: Record<string, ArchiveChangeKind[]>;
  insertOnlyChannelIds: string[];
  inserted?: { afterSeq: number; throughSeq: number };
  /** Absent when names in any guild may have changed. */
  nameGuildIds?: string[];
  pluginIds?: string[];
  /** Per channel, the only messages its changes touched; a channel absent here may have changed in any row. */
  messageIds?: Record<string, string[]>;
  /** Channels whose changes came from live gateway traffic or owner writes (not background sync/backfill). */
  liveChannelIds?: string[];
}
export type ArchiveChangedEvent = { type: 'archive-changed' } & ArchiveChange;

/** Pushed to the renderer; the renderer never polls. */
export type AppEvent =
  | { type: 'rollup-progress'; pluginId: string; name: string; building: boolean; maintaining?: boolean; dirty: number; total: number; error: string | null }
  | { type: 'attachment-save-progress'; requestId: string; done: number; total: number }
  | { type: 'account-link'; id: string; state: 'waiting' | 'done' | 'failed'; url: string | null; error: string | null; opened?: boolean }
  | { type: 'saved-messages-changed'; session: string | null; revision: number; pageEpoch: number; reset: boolean }
  | ({ type: 'archive-changed' } & ArchiveChange)
  | { type: 'sync-progress'; channelId: string; phase: 'catch-up' | 'backfill' | 'reverify' | 'idle' | 'paused' | 'error'; fetched: number; message?: string }
  /** `optedIn`: a channel now archived, which main syncs; main-only (sharedEvent drops it). */
  | { type: 'opt-in-changed'; optedIn?: string }
  /** A DM's newest message id rose; the directory patches that row instead of re-reading (list changes are archive-changed ''). */
  | { type: 'dm-activity'; channelId: string; lastMessageId: string }
  /** Discord's read states changed for these visible channels: the directory patches their rows (READY's are archive-changed ''). */
  | { type: 'read-states-changed'; states: ReadStateCount[] }
  /** Privacy mode or a private mark changed: every view re-reads what it shows. */
  | { type: 'privacy-changed' }
  /** Conversation links in these channels were rewritten (linking, Jev's judgments, the owner's marks): the Conversation window re-reads. */
  | { type: 'conversations-changed'; channelIds: string[] }
  /** Core's status (encryption) changed outside archive traffic: windows and the phone re-read it. */
  | { type: 'status-changed' }
  /** The live Discord client now shows this channel; the Archive follows it when opened. */
  | { type: 'live-channel'; guildId: string; channelId: string }
  /** Whether the live client's gateway traffic reaches ChattyPop (main/discord/liveUpdates.ts). */
  | { type: 'live-updates'; state: LiveUpdatesState }
  /** Main window's shown channel, mirrored to its panel windows. */
  | { type: 'shown-channel'; channelId: string | null }
  /** Main asks its window to reveal a panel named by a notification. */
  | { type: 'open-panel'; panelId: string }
  /** Main → the main window: open Settings at a section (a server's tray pairing a device). */
  | { type: 'open-settings'; section: string }
  /** Whether the server's Discord client is signed in (shared/discordLogin.ts). */
  | { type: 'discord-session'; state: DiscordSessionState }
  /** A sign-in relay started or stopped. */
  | { type: 'discord-login-relay'; running: boolean }
  /** One frame of the server's Discord page while a sign-in relay runs. */
  | ({ type: 'discord-login-frame' } & LoginFrame)
  /** Main asks the renderer to show a message (e.g. a clicked notification). Sent to the main window only (panel windows hand their message clicks to it). */
  | { type: 'open-message'; channelId: string; messageId?: string; compose?: ComposeIntent }
  /** Main holds this window's close or reload for its unsaved edits: the window asks the owner (state/unsavedChanges). Sent to that window only. */
  | { type: 'unsaved-changes' }
  /** Chromium's spelling suggestions for the right-clicked word; sent only to that window. */
  | { type: 'spelling-suggestions'; word: string; suggestions: string[] }
  /** Moving the archive to another folder (Settings → Archive); the app restarts when it's done. */
  | { type: 'storage-move'; phase: StorageMovePhase; doneBytes: number; totalBytes: number; message?: string }
  | { type: 'plugins-changed' }
  /** Rules or their runs changed. */
  | { type: 'rules-changed' }
  /** Message labels changed; null refreshes every loaded message. */
  | { type: 'message-labels-changed'; messageIds: string[] | null }
  /** A setting was written (by any window); every window's copy follows. */
  | { type: 'setting-changed'; key: string; value: unknown }
  /** Jev answered requests; the spend after them. */
  | { type: 'jev-spend'; spend: JevSpend }
  /** A bundled plugin's core event (channels.emit); main hands it to exactly the audiences its contract declares. */
  | { type: 'plugin-event'; pluginId: string; name: string; payload: unknown }
  /** Plugins' notes under these messages' attachments changed (a transcript's progress): open views re-read them. */
  | { type: 'attachment-notes-changed'; messageIds: string[] }
  /** Settings → Desktop's state changed (a setting, sign-in start, the hotkey, an update). Main window only. */
  | { type: 'desktop-changed'; state: DesktopState }
  /** A plugin asked for a desktop notification (main shows it). */
  /** Main learned who the signed-in Discord user is (at start and on a new sign-in). */
  | { type: 'self-changed'; userId: string }
  /** A channel's read mark moved to a message the owner saw: main marks it read on Discord, every surface re-reads counts. */
  | { type: 'channel-read'; channelId: string; messageId: string }
  /** Typing events refresh periodically until messages arrive. Optional name carries nickname/display name; verb carries custom typing wording. */
  | { type: 'typing'; channelId: string; userId: string; name?: string; verb?: string }
  | { type: 'plugin-notify'; pluginId: string; title: string; body: string; channelId?: string; messageId?: string };

/** `e` as windows and the phone get it: main's own work order (the channel to sync) stays in main, so no hidden DM shows. */
export const sharedEvent = (e: AppEvent): AppEvent => (e.type === 'opt-in-changed' && e.optedIn !== undefined ? { type: 'opt-in-changed' } : e);

/** Core → main unsolicited message carrying an AppEvent. */
export interface CoreDiagnosticMessage { kind: 'diag'; event: string; detail: Record<string, unknown> }

export interface CoreEventMessage {
  kind: 'event';
  event: AppEvent;
}

/** Core's init milestones, in order: its code loaded, then its database open. Its first answer marks init done. */
export type CoreInitStep = 'loaded' | 'database';

/** Core → main: an init milestone passed (the startup splash marks it). */
export interface CoreInitStepMessage {
  kind: 'init-step';
  step: CoreInitStep;
}

export interface CoreRequest<M extends CoreMethod = CoreMethod> {
  id: number;
  method: M;
  params: Parameters<CoreMethods[M]>;
}

export type CoreResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

/** Where bundled plugins keep their data: `root`/<plugin id>, or a legacy folder main couldn't move this run. */
export interface PluginDataDirs {
  root: string;
  unmoved: Record<string, string>;
}

export interface CoreInit {
  kind: 'init';
  /** Directory holding the archive database and media (see main/storageLocation.ts). */
  archiveDir: string;
  /** Directory of plugin folders (docs/plugins.md). */
  pluginsDir: string;
  /** Bundled plugins' data folders (app profile, not archive data). */
  pluginData: PluginDataDirs;
  /** Stored archive keys, those bound to `archiveDir` first; an encrypted archive opens with the one it uses (main/archiveKey.ts). */
  keys: string[];
  /** Host secrets supplied before plugin activation; held only in core memory. */
  openRouterKeys: OpenRouterKeyEntry[];
  typeSafeKey: string | null;
  providerApiKeys: Record<string, string>;
  proxyKey: string | null;
}

/** Where the renderer wants the live Discord view drawn, in window CSS pixels. */
export interface DiscordSlot {
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Corner radius the view is clipped to while it sits in the slot, in CSS pixels. */
  radius: number;
}

/** Session health of the embedded Discord client, as seen by ChattyPop. */
/** Live: a gateway session began on a socket ChattyPop reads. Waiting: none yet. Off: none came in time while signed in. */
export type LiveUpdatesState = 'live' | 'waiting' | 'off';

export interface DiscordProbe {
  loggedIn: boolean;
  capturedAt: number | null;
  /** History page limits observed from client requests. */
  observedLimits: number[];
  username: string | null;
  guildCount: number | null;
  error: string | null;
  /** Passive gateway capture. */
  gateway: {
    compress: string | null;
    frames: number;
    decodeErrors: number;
    events: Record<string, number>;
    recentMessageEvents: { t: string; channelId: string; messageId: string; edited: boolean }[];
  };
}

export const APP_EVENT_CHANNEL = 'app:event';

/** Renderer invoke channels map to RendererApi groups. Preload forwarders and type checks require every method to have a channel. */
export const MAIN_INVOKE = {
  openRouter: {
    signIn: 'openrouter:sign-in',
    addKey: 'openrouter:add-key',
    updateKey: 'openrouter:update-key',
    removeKey: 'openrouter:remove-key',
  },
  providerKeys: {
    setKey: 'provider-keys:set-key',
    removeKey: 'provider-keys:remove-key',
    setProxyKey: 'provider-keys:set-proxy-key',
    removeProxyKey: 'provider-keys:remove-proxy-key',
  },
  typeSafe: {
    setKey: 'typesafe:set-key',
    removeKey: 'typesafe:remove-key',
  },
  discord: {
    probe: 'discord:probe',
    /** The server and channel the live client shows now, for windows that open after it navigated. */
    shownChannel: 'discord:shown-channel',
    refreshDirectory: 'discord:directory',
    setOptIn: 'discord:opt-in',
    suggestChannels: 'discord:suggest-channels',
    /** Posts what the owner wrote in the Archive composer (OwnerMessage). */
    send: 'discord:send',
    scheduledAvailability: 'discord:scheduled-availability',
    savedMessages: 'discord:saved-messages',
    savedBookmarks: 'discord:saved-bookmarks',
    saveMessage: 'discord:save-message',
    removeSavedMessage: 'discord:remove-saved-message',
    createScheduled: 'discord:create-scheduled',
    scheduledMessages: 'discord:scheduled-messages',
    updateScheduled: 'discord:update-scheduled',
    cancelScheduled: 'discord:cancel-scheduled',
    sendScheduledNow: 'discord:send-scheduled-now',
    uploadLimit: 'discord:upload-limit',
    prepareUploads: 'discord:prepare-uploads',
    uploadChunk: 'discord:upload-chunk',
    finishUpload: 'discord:finish-upload',
    /** Edits one of the owner's messages (OwnerEdit). */
    edit: 'discord:edit',
    /** Deletes one of the owner's messages (OwnerMessageRef). */
    deleteMessage: 'discord:delete-message',
    /** Forwards a message to another channel (OwnerForward). */
    forward: 'discord:forward',
    /** Adds or takes back the owner's reaction (OwnerReaction). */
    react: 'discord:react',
    gifs: 'discord:gifs',
    /** The owner's custom theme from their Discord settings (Settings → Appearance import). */
    customTheme: 'discord:custom-theme',
    /** Writes Chat settings to the owner's Discord account (SyncedChatSettings). */
    setChatSettings: 'discord:set-chat-settings',
    expressions: 'discord:expressions',
    /** Adds or removes an emoji from the owner's Discord favorites (EmojiFavoriteChange). */
    setEmojiFavorite: 'discord:set-emoji-favorite',
    /** A custom emoji's server (EmojiSource), for its popout. */
    emojiSource: 'discord:emoji-source',
    commands: 'discord:commands',
    runCommand: 'discord:run-command',
    autocomplete: 'discord:autocomplete',
    useComponent: 'discord:use-component',
    submitModal: 'discord:submit-modal',
    roles: 'discord:roles',
    requestMembers: 'discord:request-members',
    typing: 'discord:typing',
    createThread: 'discord:create-thread',
    votePoll: 'discord:vote-poll',
    sendDirect: 'discord:send-direct',
    profile: 'discord:profile',
    mutualFriends: 'discord:mutual-friends',
    reactors: 'discord:reactors',
    pollVoters: 'discord:poll-voters',
    friends: 'discord:friends',
    startDm: 'discord:start-dm',
    dmWith: 'discord:dm-with',
    addToDm: 'discord:add-to-dm',
    closeDm: 'discord:close-dm',
    renameDm: 'discord:rename-dm',
    muteDm: 'discord:mute-dm',
    /** Signing the server's Discord client in from another machine (shared/discordLogin.ts). */
    loginState: 'discord:login-state',
    loginRelayState: 'discord:login-relay-state',
    loginStart: 'discord:login-start',
    loginStop: 'discord:login-stop',
    loginInput: 'discord:login-input',
    liveUpdates: 'discord:live-updates',
    reconnect: 'discord:reconnect',
  },
  storage: {
    info: 'storage:info',
    move: 'storage:move',
    deletePrevious: 'storage:delete-previous',
    dismissNotice: 'storage:dismiss-notice',
    setEncrypted: 'storage:encrypt',
  },
  /** A window's calls into plugins (RendererApi.plugins); main stamps their origin. */
  plugins: {
    callCore: 'plugins:call-core',
    cancelCore: 'plugins:cancel-core',
    callMain: 'plugins:call-main',
  },
  rules: {
    pickFile: 'rules:pick-file',
  },
  media: {
    saveAttachment: 'media:save-attachment',
    saveAttachmentsToFolder: 'media:save-attachments-to-folder',
    showAttachmentFolder: 'media:show-attachment-folder',
    startFileDrag: 'media:start-file-drag',
    savePdf: 'media:save-pdf',
    beginReplacement: 'media:begin-replacement',
    replacementChunk: 'media:replacement-chunk',
    finishReplacement: 'media:finish-replacement',
    abortReplacement: 'media:abort-replacement',
  },
  desktop: {
    state: 'desktop:state',
    set: 'desktop:set',
    setOpenAtLogin: 'desktop:open-at-login',
    setBadge: 'desktop:badge',
    setSplashTheme: 'desktop:splash-theme',
    checkForUpdate: 'desktop:check-update',
    installUpdate: 'desktop:install-update',
  },
  marketplace: {
    state: 'marketplace:state',
    add: 'marketplace:add',
    remove: 'marketplace:remove',
    setToken: 'marketplace:set-token',
    refresh: 'marketplace:refresh',
    install: 'marketplace:install',
    installLocal: 'marketplace:install-local',
    uninstall: 'marketplace:uninstall',
    cancel: 'marketplace:cancel',
  },
} as const satisfies { [G in keyof RendererApi]?: { [K in keyof RendererApi[G]]?: string } };
export type MainInvokeGroup = keyof typeof MAIN_INVOKE;

export const PLUGINS_OPEN_FOLDER_CHANNEL = 'plugins:open-folder';
/** Renderer → main: restart the app through its graceful close. */
export const APP_RESTART_CHANNEL = 'app:restart';
/** Renderer → main: open (or focus) a panel in its own window. */
export const PANEL_WINDOW_CHANNEL = 'window:open-panel';
/** Panel window → main: show a message (or channel) in the main window's Archive. */
export const SHOW_IN_MAIN_CHANNEL = 'window:show-in-main';
/** Main window → main: the channel its Chat area shows. */
export const SHOWN_CHANNEL_CHANNEL = 'window:shown-channel';
/** Panel window → main: the latest channel the main window reported. */
export const GET_SHOWN_CHANNEL_CHANNEL = 'window:get-shown-channel';
/** Window → main: whether it holds unsaved edits, so main asks before closing or reloading it. */
export const UNSAVED_CHANNEL = 'window:unsaved';
/** Window → main: its app is on screen, so main lifts the startup skeleton off the main window. */
export const APP_RENDERED_CHANNEL = 'window:app-rendered';
/** Window → main: a bounded page error for diagnostics. */
export const PAGE_ERROR_CHANNEL = 'window:page-error';
/** Window → main: the owner discarded its unsaved edits; main goes on with the close or reload it held. */
export const DISCARD_UNSAVED_CHANNEL = 'window:discard-unsaved';

/** ipcMain channel carrying renderer → core calls. */
export const CORE_INVOKE_CHANNEL = 'core:invoke';
/** ipcRenderer.send channel carrying the Discord view slot. */
export const DISCORD_SLOT_CHANNEL = 'discord:slot';
/** ipcRenderer.send channel carrying the Discord sidebar choices. */
export const DISCORD_SIDEBAR_CHANNEL = 'discord:sidebar';
/** Renderer → main: show a channel in the live client (guild id or "@me", channel id). */
export const DISCORD_OPEN_CHANNEL = 'discord:open-channel';

/** Gateway dispatches the archive consumes; main forwards only these to core. */
export const ARCHIVED_GATEWAY_EVENTS = [
  // Identity facts already received by the embedded client; forwarding does not opt channels into archiving.
  'READY',
  'READY_SUPPLEMENTAL',
  'GUILD_CREATE',
  'USER_UPDATE',
  'PRESENCE_UPDATE',
  'MESSAGE_CREATE',
  'MESSAGE_UPDATE',
  'MESSAGE_DELETE',
  'MESSAGE_DELETE_BULK',
  'MESSAGE_REACTION_ADD',
  'MESSAGE_REACTION_REMOVE',
  'MESSAGE_REACTION_REMOVE_ALL',
  'MESSAGE_REACTION_REMOVE_EMOJI',
  'MESSAGE_POLL_VOTE_ADD',
  'MESSAGE_POLL_VOTE_REMOVE',
  'THREAD_CREATE',
  'THREAD_UPDATE',
  'THREAD_LIST_SYNC',
  'GUILD_MEMBERS_CHUNK',
  'GUILD_MEMBER_ADD',
  'GUILD_MEMBER_UPDATE',
  'GUILD_MEMBER_REMOVE',
  'GUILD_MEMBER_LIST_UPDATE',
  'GUILD_ROLE_CREATE',
  'GUILD_ROLE_UPDATE',
  'GUILD_ROLE_DELETE',
  // DMs and group DMs (types 1 and 3); server channels' copies are ignored.
  'CHANNEL_CREATE',
  'CHANNEL_UPDATE',
  'CHANNEL_DELETE',
  'CHANNEL_RECIPIENT_ADD',
  'CHANNEL_RECIPIENT_REMOVE',
] as const;
export type ArchivedGatewayEvent = (typeof ARCHIVED_GATEWAY_EVENTS)[number];
const archivedGatewayEvents = new Set<string>(ARCHIVED_GATEWAY_EVENTS);
export const isArchivedGatewayEvent = (t: string): t is ArchivedGatewayEvent => archivedGatewayEvents.has(t);
