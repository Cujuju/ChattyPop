import { measureCoreCall } from './callStalls';
// Electron utility process owning SQLite, AI and core plugins.
import { wholeChannel, type NoteArchiveChange } from '@shared/archiveChanges';
import { ChangeBatcher, type TouchedPartition } from './changeBatcher';
import { coreTask, setTaskReport } from './coreTask';
import { noteRollupChange } from './rollups/service';
import { noteAttachmentChange } from './archiveChangeSource';
import { join } from 'node:path';
import bundledCore, { failed as failedCore } from 'virtual:bundled-plugins/core';
import {
  ARCHIVE_ATTACHMENTS_DIR,
  ARCHIVE_DB_FILE,
  ARCHIVE_MEDIA_DIR,
  type AppEvent,
  type ArchiveChange,
  type CoreEventMessage,
  type CoreInit,
  type CoreInitStep,
  type CoreInitStepMessage,
  type CoreMethods,
  type CoreRequest,
  type CoreResponse,
} from '@shared/contract';
import { userNames, type RawUser } from '@shared/discord';
import { errorMessage } from '@shared/errors';
import { SETTINGS_KEYS, resolveBackfillCutoffMs, normalizeArchiveSettings } from '@shared/settings';
import { aiSettingsFrom } from '@shared/aiProviders';
import { MS_PER_HOUR } from '@shared/units';
import { BUNDLED_PLUGINS } from '@shared/bundledPlugins';
import { installedStart } from '@main/plugins/installed/runtime';
import type { DecisionProvider } from './ai/decisions';
import { ProviderRegistry } from './ai/registry';
import { scopedCompletion, scopedDecider } from './ai/readScope';
import { Archive } from './archive';
import type { Arrived, TextMessage } from './arrival';
import { rederiveIfStale } from './derive/rederive';
import { MentionFillJob } from './derive/mentions';
import { enforceAttachmentCap } from './attachmentRetention';
import { archiveHandlers } from './archiveHandlers';
import { localSpoilerHandlers } from './localSpoilerHandlers';
import { DirSize } from './diskUsage';
import { encryptedOnDisk, encryptionOnDisk, getSetting, openDb, readStatus, rekey, setSetting, type Db } from './db';
import { archiveReadPrivacyChanged, closeArchiveReads, resumeArchiveReads } from './reads/archiveReads';
import { setArchiveReadEntry } from './reads/helperEntry';
import { TextRetentionRunner, applyTextRetention } from './textRetention';
import { suggestChannels } from './channelSuggestions';
import { mediaQueueHandlers } from './mediaQueue';
import { attachmentStoreHandlers } from './attachmentStoreHandlers';
import { aiHandlers } from './aiHandlers';
import { registerClasses } from './jev/classes';
import { registerNotable } from './jev/notable';
import { registerTags } from './jev/tags';
import { JevSpendLedger } from './jevSpend';
import { startLastSeen } from './lastSeen';
import { ConversationLinkJob } from './conversations/job';
import { ConversationJudgeJob } from './conversations/judgeJob';
import { markConversation } from './conversations/marks';
import { lastReader, recordReader } from './queries/readMarks';
import type { BundledDeps } from './plugins/bundled';
import { PluginHost } from './plugins/host';
import { adoptBundledData } from './plugins/adoption';
import { absentPlugins } from './plugins/footprints';
import { jevQueryHandlers, loadJevQueryOverrides } from './jevQueryHandlers';
import { setJevQueryOverrides } from './jev/queries';
import { pluginHandlers, queryHandlers, ruleHandlers } from './serviceHandlers';
import { createRuleActions } from './rules/hostKinds';
import { RuleEngine } from './rules/engine';
import { RuleMatcher } from './rules/matcher';
import { RuleSchedule } from './rules/schedule';
import { RuleService } from './rules/ruleService';
import { addedTextArrival, textMessage } from './queries/messageText';
import { allMuted } from './queries/notificationMute';
import { storeDerivedText, storeLinkText } from './derivedText';
import { storeLinkImages } from './messageImages';
import { watchNameWrites, type NameChange } from './nameWrites';
import { forgetMentionPools } from './queries/mentions';

/** Writes a line to main's diagnostics log. */
const coreDiag = (event: string, detail: Record<string, unknown>): void =>
  process.parentPort.postMessage({ kind: 'diag', event, detail } satisfies import('@shared/contract').CoreDiagnosticMessage);
setTaskReport(coreDiag);
// This module is the core build entry, so its folder is out/main, beside the reader entries.
setArchiveReadEntry(join(import.meta.dirname, 'archiveReadProcess.js'), coreDiag);

let db: Db | undefined;
let archive: Archive | undefined;
let dbPath = '';
let initError: Error | undefined;
/** Every answered Jev request is priced here, whichever feature asked. */
const jevLedger = new JevSpendLedger(
  () => db ?? null,
  (spend) => emit({ type: 'jev-spend', spend }),
);
const providers = new ProviderRegistry((questions, usd, tokens) => jevLedger.record(questions, usd, tokens));
let ruleSchedule: RuleSchedule | undefined;
/** The signed-in Discord user (main sends it after sign-in); null until then. */
let self: RawUser | null = null;
let ruleService: RuleService | undefined;
/** The shared rule engine; plugin triggers register against its kinds. */
let ruleEngine: RuleEngine | undefined;
/** Every stored message text runs through it; created with the engine. */
let ruleMatcher: RuleMatcher | undefined;
let plugins: PluginHost | undefined;
let conversationLinks: ConversationLinkJob | undefined;
let conversationJudge: ConversationJudgeJob | undefined;
/** Settles once the plugins folder has loaded, so every plugin is listed. */
let pluginsLoaded: Promise<void> | undefined;
/** Plugins' data folders (PluginDataDirs.root). */
let pluginDataRoot = '';
/** Media store size measured on disk (media/ holds attachments and cached icons). */
let mediaSize: DirSize | undefined;
let attachmentsDir = '';
/** Whether the database file is encrypted, as read from disk at open and after each change. */
let encrypted = false;

let previousSessionSeenAt = 0;

function ready(): { db: Db; archive: Archive } {
  if (initError) throw initError;
  if (!db || !archive) throw new Error('core not initialised');
  return { db, archive };
}

function emit(event: AppEvent): void {
  if (event.type === 'privacy-changed') {
    if (db) archiveReadPrivacyChanged(db);
    plugins?.privacyChanged();
  }
  process.parentPort.postMessage({ kind: 'event', event } satisfies CoreEventMessage);
}

/** A task of its own: views and plugins hear of the change even when these marks can't be written. */
const markTouchedRollups = coreTask('rollup marks', (changes: ArchiveChange, touched: TouchedPartition[]) => {
  if (db) for (const part of touched) noteRollupChange(db, part.channelId, changes.changes[part.channelId] ?? [], { day: part.utcDay });
});
const changeBatcher = new ChangeBatcher((changes, touched) => {
  markTouchedRollups(changes, touched);
  emit({ type: 'archive-changed', ...changes });
  plugins?.archiveChanged(changes);
});
const noteChanged: NoteArchiveChange = (rows, kinds, opts) => {
  if (!kinds.length) return;
  const { channelId } = rows;
  if (db) noteRollupChange(db, channelId, kinds, opts);
  if (kinds.some((k) => ['messages', 'edits', 'deletes', 'names'].includes(k))) forgetMentionPools(channelId);
  changeBatcher.add(rows, kinds, opts);
};

/** What name data a request changed (nameWrites.ts); set once the archive is open. */
let namesWritten: (() => NameChange | null) | undefined;

/**
 * Members, roles or access changed in `change`'s servers: the names views show, and who an @ list offers, may differ.
 * A role change restyles every member holding it, so no rows are named.
 */
function noteNamesChanged(change: NameChange): void {
  noteChanged(wholeChannel(''), ['names'], { nameGuildIds: change.guildIds ?? undefined });
}
/** Runs after each request is answered, so its failure has no caller either. */
const nameWritesTask = coreTask('name changes', () => {
  const names = db?.open ? namesWritten?.() : null; // closeArchive closes the database under its own request
  if (names) noteNamesChanged(names);
});

/** A service created at init, once the core is ready; each accessor stays a closure so it reads the current value. */
const need = <T>(service: T | undefined): T => {
  ready();
  return service!;
};
const matcher = (): RuleMatcher => need(ruleMatcher);
const rulesOf = (): RuleService => need(ruleService);

const archiveSettings = () => normalizeArchiveSettings(getSetting(ready().db, SETTINGS_KEYS.archive));
/** Start of the history window sync fills (Settings → Archive → History and sync). */
const backfillFromMs = (channelId: string): number =>
  resolveBackfillCutoffMs(archiveSettings(), channelId, Date.now(), ready().archive.channelInfo(channelId));

/** Enforces Settings → Archive → attachment cap (oldest files pruned first); a no-op when the cap is off. */
function applyAttachmentCap(): void {
  const db = ready().db;
  enforceAttachmentCap(db, attachmentsDir, archiveSettings().attachmentCapGb, (id) => noteAttachmentChange(db, noteChanged, id, true));
}

/** Text retention re-runs this often so messages move to their tier as they age. */
const TEXT_RETENTION_INTERVAL_MS = MS_PER_HOUR;
/** Enforces Settings → Archive text tier and database cap. */
const retention = new TextRetentionRunner(
  () => applyTextRetention(ready().db, archiveSettings(), Date.now(), aiSettings().jev.keepImportant, noteChanged),
  () => noteChanged(wholeChannel(''), ['disk']),
);
const applyTextTier = (): Promise<void> => retention.request();
/** The passes nobody waits for: at start, after a settings change and hourly. */
const textTierTask = coreTask('text retention', applyTextTier);

/** A Jev decider for a per-feature switch, or a message naming the switch to turn on. */
function requireDecider(feature: Parameters<ProviderRegistry['decider']>[1], hint: string): DecisionProvider {
  const jev = deciderFor(feature);
  if (!jev) throw new Error(hint);
  return jev;
}


const host = (): PluginHost => need(plugins);

/** Settings → AI: each provider's switch, model and effort, and the Jev switches. */
const aiSettings = () => aiSettingsFrom(getSetting(ready().db, SETTINGS_KEYS.ai));
/** Jev for a feature the user turned on (and a key pays for), else null; Settings apply at once. */
const deciderFor = (feature: Parameters<ProviderRegistry['decider']>[1]): DecisionProvider | null =>
  providers.decider(aiSettings(), feature);

const handlers: { [M in keyof CoreMethods]: (...p: Parameters<CoreMethods[M]>) => ReturnType<CoreMethods[M]> } = {
  ...aiHandlers({
    db: () => ready().db,
    providers,
    jevLedger,
    aiSettings,
    requireDecider,
    emit,
  }),
  ...jevQueryHandlers(
    () => ready().db,
    () => matcher(),
    emit,
  ),
  setSelf: (user) => {
    self = user;
    // Kept for the next start, whose counts leave out this account's messages before its READY.
    if (db?.open && lastReader(db) !== user.id) recordReader(db, user.id);
    matcher().setSelf(user);
    host().setSelf(user.id);
    emit({ type: 'self-changed', userId: user.id });
  },
  selfId: () => self?.id ?? null,
  syncSettled: () => ruleSchedule?.archiveCurrent(),
  lastSeenAt: () => previousSessionSeenAt,
  status: async () => ({
    ...await readStatus(ready().db, dbPath, await mediaSize!.get(), encrypted),
    textOverCapBytes: retention.overCapBytes,
  }),
  getSetting: (key) => getSetting(ready().db, key),
  allMuted: (channelIds) => allMuted(ready().db, channelIds),
  setSetting: (key, value) => {
    setSetting(ready().db, key, value);
    if (key === SETTINGS_KEYS.ai) void providers.accountsChanged(aiSettings());
    emit({ type: 'setting-changed', key, value });
    if (key === SETTINGS_KEYS.jevQueries) setJevQueryOverrides(value);
    plugins?.settingChanged(key);
    if (key === SETTINGS_KEYS.ai) {
      matcher().requestCatchUp(); // Jev may just have been turned on
      if (deciderFor('linkConversations')) conversationJudge?.kick();
      else conversationJudge?.stop();
    }
    if (key === SETTINGS_KEYS.archive) {
      applyAttachmentCap();
      textTierTask();
    }
    if (key === SETTINGS_KEYS.privacyMode) emit({ type: 'privacy-changed' });
  },
  ...localSpoilerHandlers(() => ready().db, emit),
  ...archiveHandlers({
    ready,
    emit,
    noteChanged,
    backfillFromMs,
    selfId: () => self?.id ?? null,
    lastSeenAt: () => previousSessionSeenAt,
    applyTextTier: textTierTask,
    autoArchiveSinceMs: () => archiveSettings().autoArchiveSinceMs,
  }),
  ...ruleHandlers(rulesOf),
  ...pluginHandlers(host),
  absentPlugins: async () => {
    await need(pluginsLoaded);
    return absentPlugins(ready().db, pluginDataRoot, host().list().map((p) => p.id));
  },
  suggestChannels: (samples) =>
    suggestChannels(
      scopedDecider(requireDecider('suggestChannels', 'Turn on Settings → Jev → Suggest channels to archive (and set a Jev key).'), () => ready().db),
      rulesOf().list(),
      samples,
    ),
  setEncryption: async (key) => {
    await closeArchiveReads(ready().db);
    try {
      rekey(ready().db, key);
    } finally {
      encrypted = encryptedOnDisk(dbPath); // a failed rekey may still have changed the file
      resumeArchiveReads(ready().db);
    }
  },
  archiveEncryption: () => {
    const state = encryptionOnDisk(dbPath);
    if (state !== 'absent') encrypted = state === 'encrypted'; // a fresh read also corrects the status a failed probe left
    return state;
  },
  closeArchive: async () => {
    const { db: open } = ready();
    ruleMatcher?.dispose();
    await plugins?.endActivations(); // before the close: their last writes (deactivate, pending work) still land
    await closeArchiveReads(open);
    conversationJudge?.stop();
    jevLedger.flush(); // Flush spend before archive-move restart.
    open.pragma('wal_checkpoint(TRUNCATE)');
    open.close();
    initError = new Error('The archive is being moved; ChattyPop restarts when it is done.');
  },
  conversationMark: (messageId, conversationOf, mark) => {
    markConversation(ready().db, messageId, conversationOf, mark);
    conversationLinks?.kick();
  },
  integrityCheck: () => String(ready().db.pragma('quick_check', { simple: true })),
  ...queryHandlers(
    () => ready().db,
    () => self?.id ?? null,
  ),
  ...mediaQueueHandlers(
    () => ready().db,
    () => attachmentsDir,
    (id) => {
      plugins?.attachmentStored(id); // before the cap may prune it
      applyAttachmentCap();
    },
    noteChanged,
  ),
  ...attachmentStoreHandlers(() => ready().db, () => attachmentsDir, noteChanged),
};

function reply(msg: CoreResponse): void {
  process.parentPort.postMessage(msg);
}

const initStep = (step: CoreInitStep): void => process.parentPort.postMessage({ kind: 'init-step', step } satisfies CoreInitStepMessage);

process.parentPort.on('message', async ({ data }: { data: CoreInit | CoreRequest }) => {
  if ('kind' in data) {
    // Main posts init at fork: it arrives once this module has loaded.
    providers.setOpenRouterKeys(data.openRouterKeys);
    providers.setTypeSafeKey(data.typeSafeKey);
    providers.setProviderApiKeys(data.providerApiKeys);
    providers.setProxyKey(data.proxyKey);
    initStep('loaded');
    dbPath = join(data.archiveDir, ARCHIVE_DB_FILE);
    mediaSize = new DirSize(join(data.archiveDir, ARCHIVE_MEDIA_DIR));
    attachmentsDir = join(data.archiveDir, ARCHIVE_MEDIA_DIR, ARCHIVE_ATTACHMENTS_DIR);
    try {
      db = openDb(dbPath, data.keys);
      initStep('database');
      namesWritten = watchNameWrites(db);
      encrypted = encryptedOnDisk(dbPath);
      loadJevQueryOverrides(db);
      registerNotable();
      registerClasses();
      registerTags();
      const ruleActions = createRuleActions(
        db,
        {
          runPluginCommand: async (pluginId, commandId, range) => {
            if (!plugins) throw new Error('Plugins are not ready yet.');
            return plugins.runCommand(pluginId, commandId, range);
          },
        },
        emit,
        Date.now,
      );
      const rules = (ruleEngine = new RuleEngine(db, emit, ruleActions));
      const watcher = (ruleMatcher = new RuleMatcher(db, rules, deciderFor));
      const service = (ruleService = new RuleService(db, emit, rules, watcher));
      const archiveDb = db;
      // Text a message's links gained after it arrived (a late Discord preview, a fetched post): it is judged again.
      const linkedText = (m: TextMessage, arrived: Arrived): void => watcher.check(m, arrived);
      const bundled: BundledDeps = {
        rules: rules.kinds,
        // The schedule is made below, once plugins have registered their actions.
        retryTimedRun: async (type, runId, actionId) => (await ruleSchedule?.retry(type, runId, actionId)) ?? false,
        ready: () => ready().db,
        archive: () => ready().archive,
        mediaDir: join(data.archiveDir, ARCHIVE_MEDIA_DIR),
        attachmentsDir,
        pluginData: data.pluginData,
        // Derived text dispatches as an edit. Source queue time determines arrival, preserving live classification for delayed transcripts.
        storeText: (pluginId, messageId, t, record) => {
          storeDerivedText(archiveDb, messageId, `${pluginId}:${t.key}`, t.order, t.text, record, t.part ?? null);
          const m = textMessage(archiveDb, messageId);
          if (!m) return;
          const arrived = addedTextArrival(archiveDb, messageId, t.queuedAt);
          // The text is stored either way: a failing rule check is logged, not the plugin's failure.
          try {
            watcher.check(m, arrived, t.askJev ?? true);
          } catch (err) {
            console.error('[derived text] rule check failed', err);
          }
          pluginHost.dispatchMessage(m, arrived, 'transcript'); // set below, before any plugin runs
        },
        storeLinkText: (pluginId, url, text, record) => {
          for (const id of storeLinkText(archiveDb, url, pluginId, text, record)) {
            const m = textMessage(archiveDb, id);
            if (m) linkedText(m, addedTextArrival(archiveDb, id, Date.now()));
            pluginHost.imagesShown(id); // its parts' text changed: readers (Translation) look again
          }
        },
        storeLinkImages: (pluginId, url, images, record) => {
          for (const id of storeLinkImages(archiveDb, url, pluginId, images, record)) pluginHost.imagesShown(id);
        },
        saveSetting: (key, value) => handlers.setSetting(key, value),
        aiSettings,
        providers,
        decider: deciderFor,
        catchUp: () => watcher.requestCatchUp(),
        now: Date.now,
        lastSeenAt: () => previousSessionSeenAt,
        readerNames: () => self ? userNames(self) : null,
      };
      plugins = new PluginHost(
        data.pluginsDir,
        { db, emit, diag: coreDiag, changed: noteChanged, ai: scopedCompletion(() => ready().db, providers, aiSettings), decider: () => deciderFor('pluginDecide'), bundled },
        bundledCore,
        BUNDLED_PLUGINS,
        { start: installedStart(), failed: failedCore },
      );
      const pluginHost = plugins;
      const linkDb = () => (!initError && db?.open ? db : null);
      const judge = (conversationJudge = new ConversationJudgeJob(linkDb, () => deciderFor('linkConversations'), () => links.kick()));
      const links = (conversationLinks = new ConversationLinkJob(linkDb, (channelIds) => {
        judge.kick();
        if (channelIds.length) emit({ type: 'conversations-changed', channelIds });
      }));
      archive = new Archive(
        db,
        (m, arrived) => {
          watcher.check(m, arrived);
          pluginHost.dispatchMessage(m, arrived, 'message');
        },
        linkedText,
        (id) => {
          pluginHost.imagesShown(id);
          links.kick(); // a stored message may have queued links
        },
        noteChanged,
      );
      adoptBundledData(db, BUNDLED_PLUGINS); // before any plugin reads its tables or settings
      previousSessionSeenAt = startLastSeen(() => db);
      pluginHost.startBundled(); // before any Jev catch-up (syncBuiltins may start one), so their questions ride in it
      // After archive is set: aiSettings() reads through ready().
      watcher.requestCatchUp(); // judgments an earlier session didn't finish
      rederiveIfStale(db, () => pluginHost.linksRebuilt());
      coreTask('mention fill', () => new MentionFillJob(linkDb, noteChanged).run())();
      links.start();
      judge.kick();
      applyAttachmentCap();
      textTierTask();
      setInterval(textTierTask, TEXT_RETENTION_INTERVAL_MS);
      pluginDataRoot = data.pluginData.root;
      pluginsLoaded = pluginHost.loadAll();
      ruleSchedule = new RuleSchedule(db, rules, ruleActions, previousSessionSeenAt, emit);
    } catch (err) {
      initError = err instanceof Error ? err : new Error(String(err));
    }
    return;
  }
  try {
    const handler = handlers[data.method] as (...p: unknown[]) => unknown;
    const result = data.method === 'pluginCall' ? await handler(...data.params)
      : await measureCoreCall(data.method, () => handler(...data.params), coreDiag);
    reply({ id: data.id, ok: true, result });
  } catch (err) {
    reply({ id: data.id, ok: false, error: errorMessage(err) });
  } finally {
    nameWritesTask();
  }
});
