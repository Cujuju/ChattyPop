// The Search list says what the search for the typed text is doing, and Enter opens only that search's results.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempDir } from './helpers';
import type { TestNode } from './sectionSplitHarness';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-search.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const STATE = 'test:search-state';
const MOCKED = [
  '@/api', '@/plugins/slots', '@/state/archive', '@/state/searchPanel', '@plugin-sdk/renderer/settings', '@cujuju/solidjs-seg-buttons',
  './events', './searchChoices', './SearchBuilder', './SearchResults',
];
/** The core calls, the opened messages and the parts of the list this test doesn't read. */
const STATE_SOURCE = `
import { createSignal, For } from 'solid-js';
import { createComponent, node } from '${HARNESS}';
export const searches = [], opened = [], appEvents = {};
export const api = { core: { searchMessages: (text) => new Promise((resolve, reject) => searches.push({ text, resolve, reject })) } };
export const onAppEvent = (type, handler) => { appEvents[type] = handler; };
export const openArchive = async (channelId, messageId) => { opened.push(messageId); };
export const createSetting = (key, fallback) => createSignal(fallback);
export const searchTokens = () => [], showSearch = () => {}, namedChoiceSources = {}, rememberChoice = () => {}, chipChoice = () => null;
export const SegButton = () => null, SegGroup = () => null, AddFilterStrip = () => null, FilterList = () => null, ValuePicker = () => null;
export const SearchHits = (props) => createComponent(For, { get each() { return props.hits; }, children: (h) => node('li', h.messageId) });
`;
const ENTRY_SOURCE = `
import { createSearchController } from '@/frame/searchController';
import { SearchBody } from '@/frame/SearchBody';
import { querySearch, setSearchSort } from '@/state/search';
import { node, render } from '${HARNESS}';
export { searches, opened, appEvents } from '${STATE}';
export { querySearch, setSearchSort };
export function mount() {
  const root = node('root'), input = node('input');
  let search;
  const dispose = render(() => {
    search = createSearchController('panel');
    search.setInput(input);
    return <SearchBody search={search} />;
  }, root);
  return { root, search, dispose };
}
`;

interface Search { text: string; resolve(hits: object[]): void; reject(err: unknown): void }
interface View {
  root: TestNode;
  search: { edit(text: string): void; onKey(e: object): void };
  dispose(): void;
}
let page: {
  mount(): View;
  querySearch(text: string): void;
  setSearchSort(sort: 'newest' | 'oldest'): void;
  searches: Search[];
  opened: string[];
  appEvents: Record<string, () => void>;
};
let view: View;

/** The document the controller asks for the focused element; the harness's focus() sets it. */
const dom: { activeElement: unknown; getElementById(id: string): null } = { activeElement: null, getElementById: () => null };
/** The search store's pause in typing. */
const QUERY_DEBOUNCE_MS = 150;
const hits = (...ids: string[]) => ids.map((messageId) => ({ messageId, channelId: 'c' }));
const text = (node: TestNode): string => node.text + node.children.map(text).join(' ');
const list = (): string => text(view.root).replace(/\s+/g, ' ').trim();
const press = (key: string): void => view.search.onKey({ key, preventDefault() {}, stopPropagation() {} });
const settle = () => vi.advanceTimersByTimeAsync(0);
/** Types `query` and waits until its search was asked for. */
async function ask(query: string): Promise<Search> {
  view.search.edit(query);
  await vi.advanceTimersByTimeAsync(QUERY_DEBOUNCE_MS);
  return page.searches.at(-1)!;
}
async function answered(query: string, ...ids: string[]): Promise<void> {
  (await ask(query)).resolve(hits(...ids));
  await settle();
}

beforeAll(async () => {
  vi.stubGlobal('document', dom);
  const output = tempDir();
  const fixture: Plugin = {
    name: 'search-fixture',
    resolveId: (id) => id === STATE ? id : /virtual-search\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : id === STATE ? STATE_SOURCE : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: HARNESS } })],
    resolve: { alias: [
      ...MOCKED.map((find) => ({ find, replacement: STATE })),
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'search.mjs' } } },
  });
  page = await import(pathToFileURL(join(output, 'search.mjs')).href);
});

beforeEach(() => {
  vi.useFakeTimers();
  page.searches.length = page.opened.length = 0;
  view = page.mount();
});
afterEach(() => {
  view.search.edit('');
  view.dispose();
  vi.useRealTimers();
});
afterAll(() => vi.unstubAllGlobals());

it('says it is searching until the answer, and "No matches" only for an answer without any', async () => {
  const search = await ask('alpha');
  expect(list()).toBe('Searching…');
  search.resolve([]);
  await settle();
  expect(list()).toBe('No matches');
});

it('replaces the earlier results with the reason when a search fails', async () => {
  await answered('alpha', 'a1');
  (await ask('beta')).reject(new Error('The desktop is unreachable'));
  await settle();
  expect(list()).toBe("Couldn't search: The desktop is unreachable");
  await answered('beta', 'b1');
  expect(list()).toBe('b1');
});

it('keeps searching when only a superseded search fails', async () => {
  const older = await ask('alpha');
  const newer = await ask('beta');
  older.reject(new Error('A newer search replaced this one'));
  await settle();
  expect(list()).toBe('Searching…');
  newer.resolve(hits('b1'));
  await settle();
  expect(list()).toBe('b1');
});

it('hides the results at once when privacy mode changes, then shows what the new search finds', async () => {
  await answered('alpha', 'open', 'hidden');
  page.appEvents['privacy-changed']!();
  expect(list()).toBe('Searching…');
  await vi.advanceTimersByTimeAsync(QUERY_DEBOUNCE_MS);
  page.searches.at(-1)!.resolve(hits('open'));
  await settle();
  expect(list()).toBe('open');
});

it('holds an early Enter until the typed query answers, and opens that query’s first result', async () => {
  await answered('alpha', 'a1');
  const search = await ask('beta');
  press('Enter');
  expect(page.opened).toEqual([]);
  search.resolve(hits('b1', 'b2'));
  await settle();
  expect(page.opened).toEqual(['b1']);
});

it('holds Enter while the results are read again in another order', async () => {
  await answered('alpha', 'new', 'old');
  page.setSearchSort('oldest');
  press('Enter');
  await vi.advanceTimersByTimeAsync(QUERY_DEBOUNCE_MS);
  page.searches.at(-1)!.resolve(hits('old', 'new'));
  await settle();
  expect(page.opened).toEqual(['old']);
});

it('opens a listed row chosen with the arrows at once, not the row that takes its place', async () => {
  await answered('alpha', 'a1', 'a2');
  const search = await ask('alphabet');
  press('ArrowDown');
  press('Enter');
  expect(page.opened).toEqual(['a2']);
  search.resolve(hits('b1', 'b2'));
  await settle();
  expect(page.opened).toEqual(['a2']);
});

it('forgets the row chosen in the last results when another view starts a search', async () => {
  await answered('alpha', 'a1', 'a2');
  press('ArrowDown');
  page.querySearch('mentions:me');
  press('Enter');
  expect(page.opened).toEqual([]);
  await vi.advanceTimersByTimeAsync(QUERY_DEBOUNCE_MS);
  page.searches.at(-1)!.resolve(hits('m1', 'm2'));
  await settle();
  expect(page.opened).toEqual(['m1']);
});

it('forgets the row chosen while searching when the order or privacy mode restarts the search', async () => {
  const restarts: (() => void)[] = [() => page.setSearchSort('oldest'), () => page.appEvents['privacy-changed']!()];
  for (const [i, restart] of restarts.entries()) {
    await answered(`alpha${i}`, 'a1', 'a2');
    await ask(`beta${i}`);
    press('ArrowDown');
    restart();
    press('Enter');
    await vi.advanceTimersByTimeAsync(QUERY_DEBOUNCE_MS);
    page.searches.at(-1)!.resolve(hits('b1', 'b2'));
    await settle();
  }
  expect(page.opened).toEqual(['b1', 'b1']);
});

it('opens nothing more once a listed row is opened after a held Enter', async () => {
  await answered('alpha', 'a1', 'a2');
  const search = await ask('beta');
  press('Enter');
  press('ArrowDown');
  press('Enter');
  search.resolve(hits('b1', 'b2'));
  await settle();
  expect(page.opened).toEqual(['a2']);
});

it('opens the first result for a held Enter even when the arrows moved since', async () => {
  await answered('alpha', 'a1', 'a2');
  const search = await ask('beta');
  press('Enter');
  press('ArrowDown');
  search.resolve(hits('b1', 'b2'));
  await settle();
  expect(page.opened).toEqual(['b1']);
});

it('drops a held Enter when the query changes, the search fails or the field is not focused by then', async () => {
  await ask('alpha');
  press('Enter');
  await answered('beta', 'b1');
  const failed = await ask('gamma');
  press('Enter');
  failed.reject(new Error('The desktop is unreachable'));
  await settle();
  await answered('gamma', 'g1');
  const left = await ask('delta');
  press('Enter');
  dom.activeElement = null;
  left.resolve(hits('d1'));
  await settle();
  expect(page.opened).toEqual([]);
});
