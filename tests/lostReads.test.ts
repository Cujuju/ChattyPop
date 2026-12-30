// App-wide reads (the plugin list, rules, archive status) lost on the phone: views keep the last answer, and the page reads again
// once the desktop is back.
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent } from '@shared/contract';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { PHONE_SETTINGS_READ, type PhoneCall } from '@shared/phone';
import { POSTING_PLUGIN_ID } from '@shared/posting';

// Uses Solid's browser runtime so resources load as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);
vi.mock('virtual:bundled-plugins/shared', async () => ({
  default: [(await import('./postingPlugin')).postingPlugin],
  catalog: null,
}));
// What the rules store asks for beside its reads: dialogs and navigation, which need a page.
vi.mock('../src/renderer/src/state/dialogs', () => ({ confirmDialog: async () => true, noticeDialog: async () => undefined }));
vi.mock('../src/renderer/src/state/managedControls', () => ({ managedControl: () => null }));
vi.mock('../src/renderer/src/state/ui', () => ({ openRules: () => undefined }));
vi.mock('../src/renderer/src/state/unsavedChanges', () => ({ guardUnsaved: () => undefined }));

// Renderer modules: imported by path so the node type-check doesn't follow them.
const STATE = '../src/renderer/src/state';
const PHONE_API = '../src/plugin-sdk/renderer/shell/phoneApi';
const KEPT_READ = '../src/plugin-sdk/renderer/keptRead';
type PhoneApi = { createPhoneRendererApi(transport: { call(call: PhoneCall): Promise<unknown>; listen(deliver: (e: AppEvent) => void): void }): Record<string, unknown> };
type Shown<T = unknown> = { (): T; failure: string | null };
type Rules = { rules: Shown; ruleRuns: Shown<{ id: number }[] | undefined>; setOpenRuleId(id: number | null): Promise<boolean> };
type Plugins = { plugins: Shown; pluginsLoaded(): boolean; pluginActive(id: string): boolean };

const UNREACHABLE = new DesktopUnreachableError().message;
const PLUGIN = { id: POSTING_PLUGIN_ID, bundled: true, status: 'active', name: POSTING_PLUGIN_ID, commands: [] };

/** A phone page whose calls the desktop answers from `answers`, except the ones in `lost`. */
async function phone(lost: string[]) {
  const answers: Record<string, unknown> = {
    plugins: [PLUGIN], rules: [{ id: 1, name: 'first' }], ruleRuns: [{ id: 7 }], status: { totalBytes: 1 }, jevQueryOverrides: { spam: {} },
  };
  const state = { lost: new Set(lost), reads: [] as string[] };
  let deliver: (e: AppEvent) => void = () => undefined;
  const answer = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    state.reads.push(method);
    const found = structuredClone(answers[method] ?? null);
    await settled();
    if (state.lost.has(method)) throw new DesktopUnreachableError();
    return method === PHONE_SETTINGS_READ ? params.map(() => ({ value: undefined })) : found;
  };
  const { createPhoneRendererApi } = (await import(PHONE_API)) as PhoneApi;
  const chattypop = createPhoneRendererApi({ listen: (l) => void (deliver = l), call: ({ method, params }) => answer(method, params) });
  const page = Object.assign(new EventTarget(), { chattypop: { ...chattypop, storage: { info: () => answer('storage', []) } } });
  vi.stubGlobal('window', page);
  answers['storage'] = { dir: '/archive' };
  return {
    answers, state,
    push: async (e: AppEvent) => { deliver(e); await answered(); },
    reconnect: async () => { page.dispatchEvent(new Event(DESKTOP_CONNECTED_EVENT)); await answered(); },
  };
}

const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
/** Every read under way has settled, and one more started by its failure. */
const answered = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn++) await settled();
};

beforeEach(() => vi.resetModules());

describe('the plugin list', () => {
  it('opens posting once the desktop is back after its first read was lost', async () => {
    const p = await phone(['plugins']);
    const { plugins } = (await import(`${STATE}/plugins`)) as Plugins;
    const { postingUnlocked } = (await import(`${STATE}/posting`)) as { postingUnlocked(): boolean };
    await answered();
    expect(postingUnlocked()).toBe(false);
    expect(plugins()).toEqual([]);
    p.state.lost.clear();
    await p.reconnect();
    expect(plugins()).toEqual([PLUGIN]);
    expect(postingUnlocked()).toBe(true);
  });

  it('keeps its last answer when a refresh is lost, then takes the newer one', async () => {
    const p = await phone([]);
    const { plugins, pluginActive } = (await import(`${STATE}/plugins`)) as Plugins;
    await answered();
    p.state.lost.add('plugins');
    p.answers['plugins'] = [{ ...PLUGIN, status: 'disabled' }];
    await p.push({ type: 'plugins-changed' } as AppEvent);
    expect(pluginActive(POSTING_PLUGIN_ID)).toBe(true);
    expect(plugins.failure).toBe(UNREACHABLE);
    p.state.lost.clear();
    await p.reconnect();
    expect(pluginActive(POSTING_PLUGIN_ID)).toBe(false);
    expect(plugins.failure).toBeNull();

    // An answered read isn't repeated by the next reconnect.
    const { length } = p.state.reads;
    await p.reconnect();
    expect(p.state.reads.slice(length)).not.toContain('plugins');
  });

  it('is read again when the connection returned just before the read failed', async () => {
    const p = await phone(['plugins']);
    const { pluginsLoaded } = (await import(`${STATE}/plugins`)) as Plugins;
    const back = p.reconnect();
    await settled();
    p.state.lost.clear();
    await back;
    expect(pluginsLoaded()).toBe(true);
  });
});

describe.each([
  { read: 'rules', module: 'rules', name: 'rules', before: [], after: [{ id: 1, name: 'first' }] },
  { read: 'status', module: 'core', name: 'coreStatus', before: undefined, after: { totalBytes: 1 } },
  { read: 'storage', module: 'storage', name: 'storageInfo', before: undefined, after: { dir: '/archive' } },
  { read: 'jevQueryOverrides', module: 'jevQueries', name: 'jevQueryOverrides', before: {}, after: { spam: {} } },
])('a lost read of $name', ({ read, module, name, before, after }) => {
  it('says why without throwing, and is repeated once the desktop is back', async () => {
    const p = await phone([read]);
    const shown = ((await import(`${STATE}/${module}`)) as Record<string, Shown>)[name]!;
    await answered();
    expect(shown()).toEqual(before);
    expect(shown.failure).toBe(UNREACHABLE);
    p.state.lost.clear();
    await p.reconnect();
    expect(shown()).toEqual(after);
    expect(shown.failure).toBeNull();
  });
});

it("shows no runs, and why, when the open rule's runs are lost, and reads them again once the desktop is back", async () => {
  const p = await phone(['ruleRuns']);
  const { ruleRuns, setOpenRuleId } = (await import(`${STATE}/rules`)) as Rules;
  await setOpenRuleId(1);
  await answered();
  expect(ruleRuns()).toBeUndefined();
  expect(ruleRuns.failure).toBe(UNREACHABLE);
  p.state.lost.clear();
  await p.reconnect();
  expect(ruleRuns()).toEqual([{ id: 7 }]);
});

it("shows none of the open rule's runs read before privacy changed", async () => {
  const p = await phone([]);
  const { ruleRuns, setOpenRuleId } = (await import(`${STATE}/rules`)) as Rules;
  await answered();
  await setOpenRuleId(1);
  await vi.waitUntil(() => p.state.reads.includes('ruleRuns'));
  p.answers['ruleRuns'] = [{ id: 8 }];
  const changed = p.push({ type: 'privacy-changed' } as AppEvent);
  const seen: unknown[] = [];
  const { createEffect, createRoot } = await import('solid-js');
  const stop = createRoot((dispose) => (createEffect(() => seen.push(ruleRuns()?.map((r) => r.id))), dispose));
  await changed;
  stop();
  expect(seen).not.toContainEqual([7]);
  expect(ruleRuns()).toEqual([{ id: 8 }]);
});

it("doesn't call a saved question's old wording saved when reading it back fails", async () => {
  const p = await phone([]);
  const { jevQueryOverrides, saveJevQuery } = (await import(`${STATE}/jevQueries`)) as { jevQueryOverrides: Shown; saveJevQuery(id: string, q: null): Promise<void> };
  await answered();
  p.state.lost.add('jevQueryOverrides');
  await expect(saveJevQuery('spam', null)).rejects.toThrow(`Saved, but couldn't read it back: ${UNREACHABLE}`);
  p.answers['jevQueryOverrides'] = {};
  p.state.lost.clear();
  await p.reconnect();
  expect(jevQueryOverrides()).toEqual({});
});

async function slowList() {
  const { keptRead } = (await import(KEPT_READ)) as { keptRead(fetch: () => Promise<number>): Shown<number> & { refetch(): Promise<void> } };
  const reads: PromiseWithResolvers<number>[] = [];
  const list = keptRead(() => {
    const read = Promise.withResolvers<number>();
    reads.push(read);
    return read.promise;
  });
  return { list, reads };
}

it('publishes each slow answer and folds changes during it into one following read', async () => {
  const { list, reads } = await slowList();
  void list.refetch();
  await settled();
  const done = list.refetch();
  reads[0]!.resolve(1);
  await settled();
  expect(list()).toBe(1);
  expect(reads).toHaveLength(2);
  const last = list.refetch();
  reads[1]!.resolve(2);
  await done;
  expect(list()).toBe(2);
  reads[2]!.resolve(3);
  await last;
  expect(list()).toBe(3);
});

it('waits for a second same-turn refetch to report its own failure', async () => {
  const { list, reads } = await slowList();
  reads[0]!.resolve(1);
  await settled();
  const first = list.refetch();
  let done = false;
  const second = list.refetch().then(() => { done = true; });
  await settled();
  expect(done).toBe(false);
  reads[1]!.resolve(2);
  await first;
  expect(done).toBe(false);
  reads[2]!.reject(new (await import('@shared/desktopConnection')).DesktopUnreachableError());
  await second;
  expect(list.failure).toBe(UNREACHABLE);
  expect(list()).toBe(2);
});

it('reports a read core failed, but not one lost with the connection', async () => {
  const reported = vi.fn();
  vi.stubGlobal('reportError', reported);
  const { keptRead } = (await import(KEPT_READ)) as { keptRead(fetch: () => Promise<unknown>): Shown };
  const lost = new (await import('@shared/desktopConnection')).DesktopUnreachableError();
  const failure = new Error('database is locked');
  const [unreachable, failed] = [lost, failure].map((error) => keptRead(() => Promise.reject(error)));
  await answered();
  expect(unreachable!.failure).toBe(UNREACHABLE);
  expect(failed!.failure).toBe(failure.message);
  expect(reported.mock.calls).toEqual([[failure]]);
  vi.unstubAllGlobals();
});
