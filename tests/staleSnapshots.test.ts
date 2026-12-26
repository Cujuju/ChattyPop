// A value's load-time read answers after a newer pushed or locally written value: the newer one stays (pushed values,
// settings). A read that fails leaves the stored setting alone.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent } from '@shared/contract';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { PHONE_SETTINGS_READ, type PhoneCall } from '@shared/phone';
import { SETTINGS_KEYS } from '@shared/settings';

// Uses Solid's browser runtime so signals update as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);

// Renderer modules (DOM types): imported by path so the node type-check doesn't follow them.
const EVENTS = '../src/renderer/src/state/events';
const SETTINGS = '../src/plugin-sdk/renderer/settings';
const PHONE_API = '../src/plugin-sdk/renderer/shell/phoneApi';
const SPELLING = '../src/renderer/src/state/spelling';

type Pushed = { createPushedValue<T>(load: () => Promise<T>, type: AppEvent['type'], pick: (e: AppEvent) => T): { value(): T | null } };
type Settings = { createSetting<T>(key: string, fallback: T, normalize: (v: unknown) => T): [() => T, (v: T) => Promise<void>, { ready(): boolean; patch(p: Partial<T>): Promise<void>; loaded: Promise<void> }] };
type PhoneApi = { createPhoneRendererApi(transport: { call(call: PhoneCall): Promise<unknown>; listen(deliver: (e: AppEvent) => void): void }): unknown };

/** A preload API whose reads answer when the test says, and whose events the test pushes. */
function window_() {
  let listener: (e: AppEvent) => void = () => undefined;
  let answer: (v: unknown) => void = () => undefined;
  const read = (): Promise<unknown> => new Promise((resolve) => (answer = resolve));
  vi.stubGlobal('window', {
    chattypop: {
      core: { getSetting: read, setSetting: () => Promise.resolve() },
      onEvent: (l: (e: AppEvent) => void) => ((listener = l), () => undefined),
    },
  });
  return { read, push: (e: AppEvent) => listener(e), answer: (v: unknown) => answer(v) };
}

const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
const asBool = (v: unknown): boolean => v === true;

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('a pushed value', () => {
  it('keeps a push over an older answer to its load-time read', async () => {
    const win = window_();
    const { createPushedValue } = (await import(EVENTS)) as Pushed;
    const self = createPushedValue(win.read as () => Promise<string | null>, 'self-changed', (e) => (e as { userId: string }).userId);
    win.push({ type: 'self-changed', userId: 'current-owner' } as AppEvent);
    expect(self.value()).toBe('current-owner');
    win.answer(null);
    await settled();
    expect(self.value()).toBe('current-owner');
  });

  it('adopts its load-time read when nothing was pushed', async () => {
    const win = window_();
    const { createPushedValue } = (await import(EVENTS)) as Pushed;
    const self = createPushedValue(win.read as () => Promise<string | null>, 'self-changed', (e) => (e as { userId: string }).userId);
    expect(self.value()).toBeNull();
    win.answer('owner');
    await settled();
    expect(self.value()).toBe('owner');
  });
});

describe('a setting', () => {
  it("keeps another window's change over an older stored read", async () => {
    const win = window_();
    const { createSetting } = (await import(SETTINGS)) as Settings;
    const [privacy] = createSetting('privacyMode', false, asBool);
    win.push({ type: 'setting-changed', key: 'privacyMode', value: true } as AppEvent);
    win.answer(false);
    await settled();
    expect(privacy()).toBe(true);
  });

  it('keeps a local write over an older stored read', async () => {
    const win = window_();
    const { createSetting } = (await import(SETTINGS)) as Settings;
    const [privacy, setPrivacy] = createSetting('privacyMode', false, asBool);
    void setPrivacy(true);
    win.answer(false);
    await settled();
    expect(privacy()).toBe(true);
  });

  it('adopts the stored value when nothing changed it while loading', async () => {
    const win = window_();
    const { createSetting } = (await import(SETTINGS)) as Settings;
    const [privacy] = createSetting('privacyMode', false, asBool);
    win.answer(true);
    await settled();
    expect(privacy()).toBe(true);
  });
});

describe('a setting whose read is lost on the phone', () => {
  type Archive = { textCapGb: number | null; syncPace: string };
  const FALLBACK: Archive = { textCapGb: null, syncPace: 'normal' };
  const asArchive = (v: unknown): Archive => ({ ...FALLBACK, ...(v as Partial<Archive> | undefined) });
  const asWords = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
  /** What a refused write rejects with. */
  const REFUSED = 'haven’t loaded yet';

  /** A phone page over a stored settings table, whose settings reads are lost while `offline`. */
  async function phone() {
    const stored = new Map<string, unknown>([
      [SETTINGS_KEYS.archive, { textCapGb: 5, syncPace: 'fast' }],
      [SETTINGS_KEYS.savedSearches, ['from:ann release', 'has:link rust']],
      [SETTINGS_KEYS.spellingWords, ['chattypop']],
    ]);
    const state = { offline: true, reads: 0 };
    let deliver: (e: AppEvent) => void = () => undefined;
    const { createPhoneRendererApi } = (await import(PHONE_API)) as PhoneApi;
    const chattypop = createPhoneRendererApi({
      listen: (listener) => void (deliver = listener),
      call: async ({ method, params }) => {
        if (method === 'setSetting') return void stored.set(params[0] as string, params[1]);
        state.reads++;
        await settled();
        if (state.offline) throw new DesktopUnreachableError();
        return method === PHONE_SETTINGS_READ ? params.map((key) => ({ value: stored.get(key as string) })) : stored.get(params[0] as string);
      },
    });
    const page = Object.assign(new EventTarget(), { chattypop });
    vi.stubGlobal('window', page);
    const { createSetting } = (await import(SETTINGS)) as Settings;
    const [archive, , { patch, loaded }] = createSetting(SETTINGS_KEYS.archive, FALLBACK, asArchive);
    const [searches, setSearches, { loaded: searchesLoaded, ready }] = createSetting(SETTINGS_KEYS.savedSearches, [], asWords);
    const firstReads = Promise.allSettled([loaded, searchesLoaded]);
    const answered = async (): Promise<void> => {
      for (let turn = 0; turn < 4; turn++) await settled();
    };
    return {
      stored, state, archive, patch, searches, setSearches, ready, firstReads, answered,
      push: (e: AppEvent) => deliver(e),
      reconnect: () => page.dispatchEvent(new Event(DESKTOP_CONNECTED_EVENT)),
    };
  }

  it('refuses a replacement computed before the first read failed', async () => {
    const p = await phone();
    await expect(p.setSearches([...p.searches(), 'new'])).rejects.toThrow();
    await p.firstReads;
    expect(p.stored.get(SETTINGS_KEYS.savedSearches)).toEqual(['from:ann release', 'has:link rust']);
    p.state.offline = false;
    p.reconnect();
    await p.answered();
    expect(p.searches()).toEqual(['from:ann release', 'has:link rust']);
  });

  it('makes controls ready after a successful reconnect, even with an empty list', async () => {
    const p = await phone();
    p.stored.set(SETTINGS_KEYS.savedSearches, []);
    await p.firstReads;
    expect(p.ready()).toBe(false);
    p.state.offline = false;
    p.reconnect();
    await p.answered();
    expect(p.ready()).toBe(true);
  });

  it('refuses a replacement based on a fallback superseded by the first read', async () => {
    const p = await phone();
    p.state.offline = false;
    await expect(p.setSearches(['new'])).rejects.toThrow('changed while loading');
    expect(p.stored.get(SETTINGS_KEYS.savedSearches)).toEqual(['from:ann release', 'has:link rust']);
  });

  it('keeps what is stored, and shows it once the desktop is back', async () => {
    const p = await phone();
    await p.firstReads;
    await expect(p.patch({ syncPace: 'gentle' })).rejects.toThrow(REFUSED);
    await expect(p.setSearches([...p.searches(), 'new'])).rejects.toThrow(REFUSED);
    expect(p.stored.get(SETTINGS_KEYS.archive)).toEqual({ textCapGb: 5, syncPace: 'fast' });
    expect(p.stored.get(SETTINGS_KEYS.savedSearches)).toEqual(['from:ann release', 'has:link rust']);
    await p.answered();

    p.state.offline = false;
    p.reconnect();
    await p.answered();
    expect(p.archive()).toEqual({ textCapGb: 5, syncPace: 'fast' });
    await p.patch({ syncPace: 'gentle' });
    await p.setSearches([...p.searches(), 'new']);
    expect(p.stored.get(SETTINGS_KEYS.archive)).toEqual({ textCapGb: 5, syncPace: 'gentle' });
    expect(p.stored.get(SETTINGS_KEYS.savedSearches)).toEqual(['from:ann release', 'has:link rust', 'new']);

    // A setting that has its stored value isn't read again.
    const { reads } = p.state;
    p.reconnect();
    await p.answered();
    expect(p.state.reads).toBe(reads);
  });

  it('keeps the other stored fields when one changes before the first read is back', async () => {
    const p = await phone();
    p.state.offline = false;
    await Promise.all([p.patch({ syncPace: 'gentle' }), p.firstReads]);
    expect(p.stored.get(SETTINGS_KEYS.archive)).toEqual({ textCapGb: 5, syncPace: 'gentle' });
    expect(p.archive()).toEqual({ textCapGb: 5, syncPace: 'gentle' });
  });

  it('is read again when the connection returned just before the read failed', async () => {
    const p = await phone();
    p.reconnect();
    await p.firstReads;
    p.state.offline = false;
    await p.answered();
    expect(p.archive()).toEqual({ textCapGb: 5, syncPace: 'fast' });
  });

  it('is read again by a refused write', async () => {
    const p = await phone();
    await p.firstReads;
    p.state.offline = false;
    await expect(p.patch({ syncPace: 'gentle' })).rejects.toThrow(REFUSED);
    await p.answered();
    expect(p.archive()).toEqual({ textCapGb: 5, syncPace: 'fast' });
  });

  it('refuses a change made from the fallback while the stored value is on its way', async () => {
    const p = await phone();
    await p.firstReads;
    p.state.offline = false;
    p.reconnect();
    await Promise.resolve();
    // As adding an AI account does: the whole new value worked out from what is shown.
    await expect(p.patch({ ...p.archive(), syncPace: 'gentle' })).rejects.toThrow(REFUSED);
    await p.answered();
    expect(p.stored.get(SETTINGS_KEYS.archive)).toEqual({ textCapGb: 5, syncPace: 'fast' });
    expect(p.archive()).toEqual({ textCapGb: 5, syncPace: 'fast' });
  });

  it('takes a dictionary word again once the desktop is back', async () => {
    const p = await phone();
    const { addToDictionary } = (await import(SPELLING)) as { addToDictionary(word: string): Promise<void> };
    await expect(addToDictionary('jev')).rejects.toThrow();
    p.state.offline = false;
    p.reconnect();
    await p.answered();
    await addToDictionary('jev');
    expect(p.stored.get(SETTINGS_KEYS.spellingWords)).toEqual(['chattypop', 'jev']);
  });

  it('can be written once another window sends its value', async () => {
    const p = await phone();
    await p.firstReads;
    p.push({ type: 'setting-changed', key: SETTINGS_KEYS.archive, value: { textCapGb: 7, syncPace: 'fast' } } as AppEvent);
    await p.patch({ syncPace: 'gentle' });
    expect(p.stored.get(SETTINGS_KEYS.archive)).toEqual({ textCapGb: 7, syncPace: 'gentle' });
  });
});
