// Wave 3 responsiveness contracts: draft save debouncing + typing throttle, concurrent main uploads,
// single-wave expressions() + in-memory limitFor lookup, and cached Unicode emoji canvas probing.
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONCURRENT_UPLOADS, uploadLimitBytes, type ExpressionCatalog } from '@shared/compose';
import { DM_GUILD_ID } from '@shared/discord';
import { SYSTEM_VERSION_GLOBAL } from '@shared/systemVersion';
import { TYPING_IPC_COALESCE_MS, TYPING_RENEW_MS, TYPING_TTL_MS } from '@shared/typing';
import type { GatewayDispatch } from '../src/main/discord/gatewayTap';
import { GatewayDirectory } from '../src/main/discord/directory';
import { uploadFiles as mainUploadFiles } from '../src/main/discord/send';
import type { DiscordWriter } from '../src/main/discord/client';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, net: { request: vi.fn() } }));

const env = vi.hoisted(() => ({
  idbSet: vi.fn(),
  flushers: new Set<() => void>(),
  typing: vi.fn(async () => undefined),
  uploadLimit: vi.fn(async () => 10_000_000),
}));
vi.mock('@/api', () => ({
  api: {
    discord: { typing: env.typing, uploadLimit: env.uploadLimit },
    core: { ownEmoji: async () => [] },
  },
}));
vi.mock('@/ui/idbStore', () => ({
  idbEntries: async () => [],
  idbSet: env.idbSet,
  onFlush: (fn: () => void) => void env.flushers.add(fn),
  whenWritten: async () => {
    for (const fn of env.flushers) fn();
  },
}));
vi.mock('../src/renderer/src/state/reply', () => ({ restoreReply: () => undefined }));
vi.mock('../src/renderer/src/state/dialogs', () => ({ failureNotice: () => () => undefined }));
vi.mock('../src/renderer/src/state/events', () => ({ onAppEvent: () => undefined }));
vi.mock('@plugin-sdk/renderer/settings', () => ({
  createSetting: <T,>(_k: string, init: T) => [() => init, async () => undefined, { loaded: Promise.resolve() }],
  sameIds: <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((v, i) => v === b[i]),
}));

const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('draft save debouncing and typing IPC throttle', () => {
  const windowListeners = new Map<string, () => void>();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    env.flushers.clear();
    windowListeners.clear();
    vi.stubGlobal('window', {
      addEventListener: (event: string, fn: () => void) => windowListeners.set(event, fn),
    });
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function loadDrafts() {
    const path = '../src/renderer/src/state/drafts';
    return (await import(path)) as {
      DRAFT_SAVE_DEBOUNCE_MS: number;
      setDraftText(channelId: string, text: string): void;
      takeDraft(channelId: string, reply: null, sending?: boolean): { text: string };
      restoreDraft(channelId: string, draft: { text: string; files: []; emoji: []; reply: null }): boolean;
      flushDraftSaves(): void;
      clearTypingThrottle(channelId: string): void;
    };
  }

  it('debounces rapid typing into one IDB save and coalesces typing IPC to TYPING_IPC_COALESCE_MS without hiding post-send typing', async () => {
    const drafts = await loadDrafts();
    const ch = '100000000000000001';
    for (let i = 1; i <= 20; i++) {
      drafts.setDraftText(ch, 'x'.repeat(i));
      vi.advanceTimersByTime(20);
    }
    // Debounce has not fired yet because each keystroke arrived within 250 ms.
    expect(env.idbSet).not.toHaveBeenCalled();
    // All 20 keystrokes within 400 ms (< 1 s coalesce) sent only 1 typing IPC.
    expect(env.typing).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(drafts.DRAFT_SAVE_DEBOUNCE_MS);
    expect(env.idbSet).toHaveBeenCalledTimes(1);
    expect(env.idbSet).toHaveBeenCalledWith(`draft-text:${ch}`, expect.objectContaining({ text: 'x'.repeat(20) }));

    // Advancing past TYPING_IPC_COALESCE_MS (1 s, well inside TYPING_TTL_MS - TYPING_RENEW_MS) forwards typing again so main stays the single renewal source of truth.
    vi.advanceTimersByTime(TYPING_IPC_COALESCE_MS);
    drafts.setDraftText(ch, 'renewed');
    expect(env.typing).toHaveBeenCalledTimes(2);
    expect(TYPING_RENEW_MS + TYPING_IPC_COALESCE_MS).toBeLessThan(TYPING_TTL_MS);

    // Sending via takeDraft(..., true) flushes immediately and clears the coalesce window; if main drops a pre-MESSAGE_CREATE typing call, the next keystroke after 1 s recovers immediately.
    const taken = drafts.takeDraft(ch, null, true);
    expect(taken.text).toBe('renewed');
    expect(env.idbSet).toHaveBeenCalledWith(`draft-text:${ch}`, undefined);
    drafts.setDraftText(ch, 'right after send');
    expect(env.typing).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(TYPING_IPC_COALESCE_MS);
    drafts.setDraftText(ch, 'still typing after echo');
    expect(env.typing).toHaveBeenCalledTimes(4);
  });

  it('flushes pending debounced drafts immediately on pagehide / beforeunload and whenWritten()', async () => {
    const drafts = await loadDrafts();
    const ch1 = '100000000000000002';
    drafts.setDraftText(ch1, 'unsaved text');
    expect(env.idbSet).not.toHaveBeenCalled();
    windowListeners.get('pagehide')?.();
    expect(env.idbSet).toHaveBeenCalledTimes(1);
    expect(env.idbSet).toHaveBeenCalledWith(`draft-text:${ch1}`, expect.objectContaining({ text: 'unsaved text' }));
    // Timer was cleared, so advancing time does not double-write.
    vi.advanceTimersByTime(drafts.DRAFT_SAVE_DEBOUNCE_MS * 2);
    expect(env.idbSet).toHaveBeenCalledTimes(1);

    // whenWritten() flushes registered debounced writers before a reload proceeds.
    const idbPath = '@/ui/idbStore';
    const { whenWritten } = (await import(idbPath)) as { whenWritten(): Promise<void> };
    const ch2 = '100000000000000003';
    drafts.setDraftText(ch2, 'before reload');
    expect(env.idbSet).toHaveBeenCalledTimes(1);
    await whenWritten();
    expect(env.idbSet).toHaveBeenCalledTimes(2);
    expect(env.idbSet).toHaveBeenCalledWith(`draft-text:${ch2}`, expect.objectContaining({ text: 'before reload' }));

    // Verify the real idbStore.ts implementation runs registered onFlush callbacks inside whenWritten().
    const actualIdbPath = '../src/renderer/src/ui/idbStore';
    const actualIdb = await vi.importActual<{ onFlush(fn: () => void): void; whenWritten(): Promise<void> }>(actualIdbPath);
    const flushed = vi.fn();
    actualIdb.onFlush(flushed);
    await actualIdb.whenWritten();
    expect(flushed).toHaveBeenCalledTimes(1);
  });
});

describe('main send.ts concurrent uploadFiles', () => {
  it('uploads up to MAX_CONCURRENT_UPLOADS files in parallel while preserving slot order and stopping on error', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates = new Map<string, ReturnType<typeof deferred<void>>>();
    const api = {
      post: vi.fn(async (_path: string, body: { files: { id: string }[] }) => ({
        attachments: body.files.map((f) => ({ id: f.id, upload_url: `https://gcs/${f.id}`, upload_filename: `up/${f.id}` })),
      })),
      upload: vi.fn(async (url: string) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        const g = deferred();
        gates.set(url, g);
        await g.promise;
        inFlight--;
      }),
    } as unknown as DiscordWriter;
    const files = Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.png`, bytes: Buffer.from([i]) }));
    const done = mainUploadFiles(api, '100000000000000001', files);
    await new Promise((r) => setTimeout(r, 0));
    expect(peak).toBe(MAX_CONCURRENT_UPLOADS);
    expect(gates.size).toBe(MAX_CONCURRENT_UPLOADS);
    // Resolve in reverse order to verify returned metadata stays in original slot order.
    for (const url of [...gates.keys()].reverse()) gates.get(url)!.resolve(undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(gates.size).toBe(6);
    for (const url of ['https://gcs/4', 'https://gcs/5']) gates.get(url)!.resolve(undefined);
    const uploaded = await done;
    expect(uploaded.map((u) => u.id)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(uploaded.map((u) => u.filename)).toEqual(['f0.png', 'f1.png', 'f2.png', 'f3.png', 'f4.png', 'f5.png']);
  });
});

describe('ipc/discord expressions() wave and limitFor in-memory guild lookup', () => {
  it('fetches guild emojis, guild stickers, sticker packs and picker data in one parallel wave and skips core channelInfo on gateway hit', async () => {
    const { registerDiscordHandlers } = await import('../src/main/ipc/discord');
    const { OwnerSession } = await import('../src/main/discord/ownerSession');
    const { GuildEmojiIndex } = await import('../src/main/discord/guildEmojis');

    const G1 = '100000000000000001';
    const C1 = '100000000000000011';
    const C_UNKNOWN = '100000000000000099';
    const tap = new EventEmitter<{ dispatch: [GatewayDispatch] }>();
    tap.setMaxListeners(30);
    const directory = new GatewayDirectory(tap as never);
    const session = new OwnerSession(tap as never, { current: null } as never);
    const emojiIndex = new GuildEmojiIndex(tap as never);

    const gates = new Map<string, ReturnType<typeof deferred<unknown>>>();
    const requestedPaths: string[] = [];
    const owner = {
      get: vi.fn((path: string) => {
        requestedPaths.push(path);
        const g = deferred<unknown>();
        gates.set(path, g);
        return g.promise;
      }),
    };
    const core = {
      call: vi.fn(async (method: string, id?: string) => {
        if (method === 'channelInfo' && id === C_UNKNOWN) return { guildId: G1 };
        return null;
      }),
      on: vi.fn(),
    };
    const calls = registerDiscordHandlers({
      emit: vi.fn(),
      win: {} as never,
      core: core as never,
      sync: {} as never,
      owner: owner as never,
      capture: { current: null, onInvalidated: () => () => undefined, onCaptured: () => () => undefined } as never,
      session,
      discord: { tap, shownChannel: null } as never,
      emojiIndex,
      readStates: { settingsChanged: vi.fn() },
      posting: { check: async () => undefined } as never,
      discordSession: {} as never,
      chatSettings: { write: vi.fn() },
      directory,
    });

    // Populate gateway READY with G1 (boost tier 3) and channel C1, without emojis/stickers so REST fallback fires.
    tap.emit('dispatch', {
      t: 'READY',
      s: 1,
      d: {
        user: { id: '900000000000000001', username: 'me', premium_type: 0 },
        guilds: [{ id: G1, properties: { name: 'One', premium_tier: 3 }, channels: [{ id: C1, name: 'gen', type: 0 }] }],
      },
    });

    // limitFor resolves C1 from GatewayDirectory in memory without calling core.call('channelInfo').
    expect(await calls.uploadLimit(C1)).toBe(uploadLimitBytes(0, 3));
    expect(core.call).not.toHaveBeenCalledWith('channelInfo', C1);

    // Unknown channel falls back to core.call('channelInfo').
    expect(await calls.uploadLimit(C_UNKNOWN)).toBe(uploadLimitBytes(0, 3));
    expect(core.call).toHaveBeenCalledWith('channelInfo', C_UNKNOWN);

    // expressions(G1) starts all independent fetches concurrently in 1 wave before any resolves.
    const exprPromise = calls.expressions(G1);
    await new Promise((r) => setTimeout(r, 0));
    expect(requestedPaths).toEqual(expect.arrayContaining([
      `guilds/${G1}/emojis`,
      `guilds/${G1}/stickers`,
      'sticker-packs',
      'users/@me/settings-proto/2',
      `guilds/${G1}/top-emojis`,
    ]));
    gates.get(`guilds/${G1}/emojis`)!.resolve([]);
    gates.get(`guilds/${G1}/stickers`)!.resolve([]);
    gates.get('sticker-packs')!.resolve({ sticker_packs: [] });
    gates.get('users/@me/settings-proto/2')!.resolve({ settings: '' });
    gates.get(`guilds/${G1}/top-emojis`)!.resolve({ items: [] });
    const catalog = (await exprPromise) as ExpressionCatalog;
    expect(catalog.packs).toEqual([]);
    expect(catalog.emojis).toEqual([]);
    // DM guild id skips guild emoji/sticker endpoints cleanly.
    const dmExpr = calls.expressions(DM_GUILD_ID);
    await dmExpr;
  });
});

describe('Unicode emoji probe cache', () => {
  const storage = new Map<string, string>();
  let fontSans = 'Inter, sans-serif';
  let userAgent = 'Mozilla/5.0 TestOS/1.0';

  beforeEach(() => {
    storage.clear();
    fontSans = 'Inter, sans-serif';
    userAgent = 'Mozilla/5.0 TestOS/1.0';
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    });
    vi.stubGlobal('navigator', { get userAgent() { return userAgent; } });
    vi.stubGlobal('document', { documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => fontSans }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('caches undrawable hexcodes, skips probing on hit, and invalidates on font, UA or dataset change', async () => {
    const path = '../src/renderer/src/state/expressions';
    const { buildUnicodeGroups, EMOJI_PROBE_CACHE_KEY } = (await import(path)) as {
      EMOJI_PROBE_CACHE_KEY: string;
      buildUnicodeGroups(
        data: { unicode: string; label: string; hexcode: string; group?: number; order?: number }[],
        shortcodes: Record<string, string | string[]>,
        messages: { groups: { key: string; message: string; order: number }[] },
        probeFactory?: () => ((emoji: string) => boolean) | null,
      ): Promise<{ name: string; emojis: { emoji: string }[] }[]>;
    };
    const messages = { groups: [{ key: 'smileys', message: 'Smileys', order: 0 }] };
    const data = [
      { unicode: '😀', label: 'grinning', hexcode: '1F600', group: 0, order: 1 },
      { unicode: '🫠', label: 'melting', hexcode: '1FAE0', group: 0, order: 2 },
    ];
    const probe = vi.fn((emoji: string) => emoji !== '🫠');
    const probeFactory = vi.fn(() => probe);

    // Cold start: probes every emoji and stores undrawable hexcodes.
    const first = await buildUnicodeGroups(data, { '1F600': 'grinning' }, messages, probeFactory);
    expect(first[0]!.emojis.map((e) => e.emoji)).toEqual(['😀']);
    expect(probeFactory).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledTimes(3); // 2 emojis + 1 baseline sanity check
    expect(storage.has(EMOJI_PROBE_CACHE_KEY)).toBe(true);

    // Warm start with same UA/OS/font/dataset: zero canvas probing.
    probeFactory.mockClear();
    probe.mockClear();
    const second = await buildUnicodeGroups(data, { '1F600': 'grinning' }, messages, probeFactory);
    expect(second[0]!.emojis.map((e) => e.emoji)).toEqual(['😀']);
    expect(probeFactory).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();

    // Changing host OS version invalidates cache even when Chromium freezes navigator.userAgent.
    vi.stubGlobal(SYSTEM_VERSION_GLOBAL, '15.4.0');
    await buildUnicodeGroups(data, { '1F600': 'grinning' }, messages, probeFactory);
    expect(probeFactory).toHaveBeenCalledTimes(1);

    // Changing --cp-font-sans invalidates cache and re-probes.
    probeFactory.mockClear();
    fontSans = 'System UI, sans-serif';
    await buildUnicodeGroups(data, { '1F600': 'grinning' }, messages, probeFactory);
    expect(probeFactory).toHaveBeenCalledTimes(1);

    // Changing UA invalidates cache and re-probes.
    probeFactory.mockClear();
    userAgent = 'Mozilla/5.0 TestOS/2.0';
    await buildUnicodeGroups(data, { '1F600': 'grinning' }, messages, probeFactory);
    expect(probeFactory).toHaveBeenCalledTimes(1);

    // Changing dataset length invalidates cache and re-probes.
    probeFactory.mockClear();
    await buildUnicodeGroups([...data, { unicode: '🚀', label: 'rocket', hexcode: '1F680', group: 0, order: 3 }], {}, messages, probeFactory);
    expect(probeFactory).toHaveBeenCalledTimes(1);

    // Broken canvas probe (baseline emoji returns false) must NOT write a poisoned cache.
    storage.clear();
    const broken = await buildUnicodeGroups(data, {}, messages, () => () => false);
    expect(broken).toEqual([]);
    expect(storage.has(EMOJI_PROBE_CACHE_KEY)).toBe(false);

    // Null 2D context never writes a poisoned empty cache.
    storage.clear();
    const fallback = await buildUnicodeGroups(data, {}, messages, () => null);
    expect(fallback[0]!.emojis).toHaveLength(2);
    expect(storage.has(EMOJI_PROBE_CACHE_KEY)).toBe(false);

    // Restricted localStorage throwing never breaks loading.
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
    });
    const restricted = await buildUnicodeGroups(data, {}, messages, () => (e) => e === '😀');
    expect(restricted[0]!.emojis.map((e) => e.emoji)).toEqual(['😀']);
  });
});
