// Host defines permitted phone calls/events; transport plugins supply delivery only.
import { APP_RESTART_CHANNEL, MAIN_INVOKE, type AppEvent, type RendererApi } from '@shared/contract';
import type { PluginCallResult } from '@shared/pluginCall';
import type { ExportFormat, HtmlPage, PdfPage } from '@shared/htmlPage';
import { DesktopUnreachableError, PHONE_SETTINGS_READ, phoneBatchSetting, phoneShare, type PhoneSettingResult, isPhoneDeviceSetting, phoneMayCallPlugin, phoneMayWriteSetting, type PhoneCall, type PhoneDiscordMethod } from '@shared/phone';
import { SERVER_SCREEN_CORE_METHODS } from '@shared/remote';
import { SCHEDULE_UNCONFIRMED } from '@shared/scheduledMessages';

/** How a phone page reaches the desktop. */
export interface PhoneTransport {
  /** Sends one call to the desktop and resolves with its result (DesktopUnreachableError when nothing answers). */
  call(call: PhoneCall): Promise<unknown>;
  /** Starts delivering the desktop's app events to `deliver`; called once, when the page first subscribes. */
  listen(deliver: (e: AppEvent) => void): void;
  /**
   * Opens an export in the device's browser: the HTML itself, or the desktop's PDF of it (ctx.pdf). Runs within the tap that asked,
   * where a browser may open a window, while page is still being made. Absent: openPage, else an HTML export downloads.
   */
  openExport?(page: Promise<HtmlPage | PdfPage>, format: ExportFormat): void;
  /** Older transports' openExport, for a page already made; a pending page reaches it once made, outside the tap. */
  openPage?(page: HtmlPage | PdfPage, format: ExportFormat): void;
}

type Opener = (page: Promise<HtmlPage | PdfPage>, format: ExportFormat) => void;
/** The transport's way to open an export: its openExport, else its openPage once the page is made; null for neither. */
function openerOf(t: PhoneTransport): Opener | null {
  if (t.openExport) return (page, format) => t.openExport!(page, format);
  if (t.openPage) return (page, format) => void page.then((p) => t.openPage!(p, format));
  return null;
}

/** Coalesce synchronous host reads without caching values across turns. Device and plugin reads retain their own routes. */
function phoneSettingReads(transport: PhoneTransport) {
  type Read = { resolve(value: unknown): void; reject(error: unknown): void };
  let pending = new Map<string, Read[]>();
  const single = (key: string) => transport.call({ group: 'core', method: 'getSetting', params: [key] });
  async function flush(): Promise<void> {
    if (!pending.size) return;
    const batch = pending;
    pending = new Map();
    const keys = [...batch.keys()];
    try {
      const results = keys.length === 1 ? [{ value: await single(keys[0]!) }]
        : await transport.call({ group: 'core', method: PHONE_SETTINGS_READ, params: keys }) as PhoneSettingResult[];
      if (!Array.isArray(results) || results.length !== keys.length) throw new Error('Invalid phone settings reply.');
      keys.forEach((key, i) => {
        const result = results[i]!;
        for (const read of batch.get(key)!) {
          if ('value' in result) read.resolve(result.value);
          else read.reject(new Error(`Could not read setting ${key}.`));
        }
      });
    } catch (error) {
      for (const reads of batch.values()) for (const read of reads) read.reject(error);
    }
  }
  function get(key: string): Promise<unknown> {
    if (isPhoneDeviceSetting(key)) return single(key);
    if (!phoneShare(key)) return Promise.resolve(undefined);
    if (!phoneBatchSetting(key)) return single(key);
    return new Promise((resolve, reject) => {
      if (!pending.size) queueMicrotask(() => void flush());
      const reads = pending.get(key) ?? [];
      reads.push({ resolve, reject });
      pending.set(key, reads);
    });
  }
  return { get, flush };
}

declare const phoneApi: unique symbol;
/** The renderer API a phone page installs; only createPhoneRendererApi makes one, so an installed API is always the phone's. */
export type PhoneRendererApi = RendererApi & { readonly [phoneApi]: true; readonly openExport?: Opener };

const unavailable = (what: string) => (): Promise<never> => Promise.reject(new Error(`${what} is only on the desktop.`));
const ignored = (): void => {};

/** The phone's renderer API over `transport`: calls the phone may make travel; the rest refuse or do nothing. */
export function createPhoneRendererApi(transport: PhoneTransport): PhoneRendererApi {
  const settings = phoneSettingReads(transport);
  const core = new Proxy({} as RendererApi['core'], {
    get: (_t, method: string) => {
      if (method === 'getSetting') return settings.get;
      // Its own settings (PHONE_DEVICE_SETTINGS) and the PC's it may write reach its transport; view choices (density, filters) last this visit.
      return (SERVER_SCREEN_CORE_METHODS as readonly string[]).includes(method) ? unavailable('Account sign-in') : method === 'setSetting'
        ? (key: string, value: unknown) => {
            void settings.flush();
            return isPhoneDeviceSetting(key) || phoneMayWriteSetting(key) ? transport.call({ group: 'core', method, params: [key, value] }) : Promise.resolve();
          }
        : (...params: unknown[]) => transport.call({ group: 'core', method, params });
    },
  });

  type DiscordApi = RendererApi['discord'];
  /** A Discord call the phone makes through the desktop (PHONE_DISCORD_METHODS). */
  const relay = <K extends PhoneDiscordMethod>(method: K): DiscordApi[K] =>
    ((...params: unknown[]) => transport.call({ group: 'discord', method, params })) as DiscordApi[K];

  /** A dropped creation reply cannot prove that Discord refused it: retain the draft's uncertain-send guard. */
  const createScheduled: DiscordApi['createScheduled'] = async (message) => {
    try {
      const item = await relay('createScheduled')(message);
      if (!item || typeof item.scheduled_message_id !== 'string' || !item.scheduled_message_id
        || !Number.isFinite(Date.parse(item.send_at_timestamp)) || item.create_args?.channel_id !== message.channelId)
        throw new Error(SCHEDULE_UNCONFIRMED);
      return item;
    } catch (error) {
      // A missing desktop or interrupted response body leaves creation uncertain.
      if (error instanceof DesktopUnreachableError || error instanceof TypeError || (error instanceof Error && error.name === 'AbortError'))
        throw new Error(SCHEDULE_UNCONFIRMED);
      throw error;
    }
  };

  /** A main call the phone makes through the desktop by its channel (PHONE_MAIN_CALLS). */
  const viaMain =
    <F extends (...args: never[]) => Promise<unknown>>(channel: string): F =>
      ((...params: unknown[]) => transport.call({ group: 'main', method: channel, params })) as unknown as F;
  const { openRouter, typeSafe, providerKeys, storage, desktop, marketplace } = MAIN_INVOKE;

  const listeners = new Set<(e: AppEvent) => void>();
  let listening = false;

  const api: RendererApi = {
    // Served pages report through their error route.
    reportPageError: ignored,
    core,
    // Sign-in opens the PC's browser; keys typed here travel to the desktop, which encrypts and keeps them.
    openRouter: { signIn: unavailable('OpenRouter sign-in'), addKey: viaMain(openRouter.addKey), updateKey: viaMain(openRouter.updateKey), removeKey: viaMain(openRouter.removeKey) },
    typeSafe: { setKey: viaMain(typeSafe.setKey), removeKey: viaMain(typeSafe.removeKey) },
    providerKeys: {
      setKey: viaMain(providerKeys.setKey),
      removeKey: viaMain(providerKeys.removeKey),
      setProxyKey: viaMain(providerKeys.setProxyKey),
      removeProxyKey: viaMain(providerKeys.removeProxyKey),
    },
    discord: {
      setSlot: ignored,
      setSidebar: ignored,
      openChannel: ignored,
      probe: unavailable('Discord diagnostics'),
      shownChannel: () => Promise.resolve(null),
      refreshDirectory: unavailable('Refreshing servers'),
      setOptIn: unavailable('Choosing archived channels'),
      suggestChannels: unavailable('Channel suggestions'),
      savedMessages: relay('savedMessages'),
      savedBookmarks: relay('savedBookmarks'),
      saveMessage: relay('saveMessage'),
      removeSavedMessage: relay('removeSavedMessage'),
      send: relay('send'),
      scheduledAvailability: relay('scheduledAvailability'),
      createScheduled,
      scheduledMessages: relay('scheduledMessages'),
      updateScheduled: relay('updateScheduled'),
      cancelScheduled: relay('cancelScheduled'),
      sendScheduledNow: relay('sendScheduledNow'),
      uploadLimit: relay('uploadLimit'),
      prepareUploads: relay('prepareUploads'),
      uploadChunk: relay('uploadChunk'),
      finishUpload: relay('finishUpload'),
      edit: relay('edit'),
      deleteMessage: relay('deleteMessage'),
      forward: relay('forward'),
      react: relay('react'),
      gifs: relay('gifs'),
      customTheme: viaMain(MAIN_INVOKE.discord.customTheme),
      expressions: relay('expressions'),
      setEmojiFavorite: relay('setEmojiFavorite'),
      emojiSource: relay('emojiSource'),
      commands: relay('commands'),
      runCommand: relay('runCommand'),
      autocomplete: relay('autocomplete'),
      useComponent: relay('useComponent'),
      submitModal: relay('submitModal'),
      roles: relay('roles'),
      requestMembers: relay('requestMembers'),
      typing: relay('typing'),
      createThread: relay('createThread'),
      votePoll: relay('votePoll'),
      sendDirect: relay('sendDirect'),
      profile: relay('profile'),
      mutualFriends: relay('mutualFriends'),
      reactors: relay('reactors'),
      pollVoters: relay('pollVoters'),
      setChatSettings: relay('setChatSettings'),
      // Managing DMs stays on the desktop (docs/dms.md §4.1).
      friends: unavailable('Starting a conversation'),
      startDm: unavailable('Starting a conversation'),
      dmWith: unavailable('Starting a conversation'),
      addToDm: unavailable('Adding people'),
      closeDm: unavailable('Closing a conversation'),
      renameDm: unavailable('Renaming a group'),
      muteDm: unavailable('Muting a conversation'),
      // Signing Discord in from another machine is a desktop's (a remote desktop's) job.
      loginState: () => Promise.resolve('unknown'),
      loginRelayState: () => Promise.resolve({ running: false, frame: null }),
      loginStart: unavailable('Signing in to Discord'),
      loginStop: unavailable('Signing in to Discord'),
      loginInput: unavailable('Signing in to Discord'),
      // The live client's health shows in the desktop's header.
      liveUpdates: unavailable('Live update status'),
      reconnect: unavailable('Reconnecting Discord'),
    },
    // Moving the archive picks a folder on the PC.
    storage: { info: viaMain(storage.info), move: unavailable('Moving the archive'), deletePrevious: unavailable('Deleting the previous archive'), dismissNotice: unavailable('Archive notices'), setEncrypted: viaMain(storage.setEncrypted) },
    plugins: {
      // A member whose audiences leave out the phone fails here, not at the desktop.
      callCore: (pluginId, name, args, request) =>
        phoneMayCallPlugin(pluginId, name)
          ? (transport.call({ group: 'plugins', method: 'callCore', params: [pluginId, name, args, request] }) as Promise<PluginCallResult>)
          : unavailable('This plugin feature')(),
      cancelCore: (pluginId, id) => transport.call({ group: 'plugins', method: 'cancelCore', params: [pluginId, id] }) as Promise<void>,
      callMain: unavailable('This plugin feature'),
    },
    rules: { pickFile: unavailable('Rule files') },
    // The phone's page saves through its browser: the media route is its own origin, so a download link works there.
    // A PDF opens through the transport's openPage instead (exportPdfPage).
    media: {
      saveAttachmentsToFolder: unavailable('Saving files to a folder'),
      showAttachmentFolder: unavailable('Showing a folder'), startFileDrag: unavailable('Dragging stored files'),
      saveAttachment: unavailable('Saving files'), savePdf: unavailable('Saving a PDF'),
      beginReplacement: unavailable('Compressing stored attachments'),
      replacementChunk: unavailable('Compressing stored attachments'),
      finishReplacement: unavailable('Compressing stored attachments'),
      abortReplacement: unavailable('Compressing stored attachments'),
    },
    desktop: {
      state: viaMain(desktop.state),
      set: viaMain(desktop.set),
      setOpenAtLogin: viaMain(desktop.setOpenAtLogin),
      setBadge: () => Promise.resolve(),
      setSplashTheme: () => Promise.resolve(),
      checkForUpdate: viaMain(desktop.checkForUpdate),
      installUpdate: viaMain(desktop.installUpdate),
    },
    marketplace: {
      state: viaMain(marketplace.state),
      add: viaMain(marketplace.add),
      remove: viaMain(marketplace.remove),
      setToken: viaMain(marketplace.setToken),
      refresh: viaMain(marketplace.refresh),
      install: viaMain(marketplace.install),
      installLocal: viaMain(marketplace.installLocal),
      uninstall: viaMain(marketplace.uninstall),
      cancel: viaMain(marketplace.cancel),
    },
    openPluginsFolder: unavailable('Opening the plugins folder'),
    restartApp: viaMain(APP_RESTART_CHANNEL),
    openPanelWindow: () => Promise.resolve(),
    showInMainWindow: ignored,
    reportShownChannel: ignored,
    getShownChannel: () => Promise.resolve(null),
    // The phone's page closes with the browser tab; main has no window of it to hold.
    setUnsaved: ignored,
    discardUnsaved: ignored,
    onEvent: (listener) => {
      listeners.add(listener);
      if (!listening) {
        listening = true;
        transport.listen((e) => listeners.forEach((l) => l(e)));
      }
      return () => listeners.delete(listener);
    },
  };
  const openExport = openerOf(transport);
  return { ...api, ...(openExport ? { openExport } : {}) } as PhoneRendererApi;
}
