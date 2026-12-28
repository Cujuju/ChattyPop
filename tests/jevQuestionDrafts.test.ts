// Settings → Jev → Queries over the real stores: unsaved wording outlives its editor, and a saved one is never hidden.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JEV_QUERIES, type JevQueryOverrides } from '@shared/jevQueries';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { NO_PLUGIN_SOURCE, bundledPlugins } from '../bundledPlugins';
import { tempDir } from './helpers';
import type { TestNode } from './sectionSplitHarness';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-jev-question-drafts.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
/** Segmented buttons order themselves by DOM position, which the harness has none of. */
const SEG_BUTTONS = 'test:seg-buttons';
const ENTRY_SOURCE = `
import { JevQueriesSection } from '@/views/settings/JevQueriesSection';
import { setSelected } from '@/state/jevNavigation';
import { jevQueryOverrides } from '@/state/jevQueries';
import { node, render } from '${HARNESS}';
export { setSelected as select };
export { jevQueryDraft as draftOf } from '@/state/jevQueries';
export const refetch = () => jevQueryOverrides.refetch();
export function mount() {
  const root = node('root');
  return { root, dispose: render(() => <JevQueriesSection />, root) };
}
`;
const [FIRST, SECOND, THIRD] = JEV_QUERIES.map((d) => d.id) as [string, string, string];
const DRAFT = 'Is this my own wording?';
const STORED = 'Is this the wording I saved?';

interface View { root: TestNode; dispose(): void }
let mount: () => View;
let select: (id: string) => void;
let draftOf: (id: string) => CustomJevQuestion | undefined;
let refetch: () => Promise<void>;
let view: View | undefined;
const overrides: JevQueryOverrides = { [THIRD]: { ...JEV_QUERIES[2]!.defaults, question: STORED } };
/** Answers the overrides' first read, held until a test has an editor open. */
let answerOverrides: () => void;
const held = new Promise<void>((resolve) => { answerOverrides = resolve; });

/** While set, a save waits for it. */
let storing: Promise<void> | undefined;
/** While set, reading what is stored fails. */
let readFails = false;
/** While set, a read waits for it. */
let reading: Promise<void> | undefined;
/** While set, a save is refused. */
let refused = false;
/** While set, a save is stored but its reply is lost. */
let replyLost = false;

const nodes = (node: TestNode): TestNode[] => [node, ...node.children.flatMap(nodes)];
const text = (node: TestNode): string => node.text + node.children.map(text).join('');
const question = (): TestNode | undefined => nodes(view!.root).find((node) => node.tag === 'textarea');
const wording = (): unknown => question()?.props.value;
const type = (value: string): void => (question()!.props.onInput as (e: unknown) => void)({ currentTarget: { value, style: {} } });
const status = (): string => text(nodes(view!.root).find((node) => node.tag === 'footer')!.children[0]!);
const press = (label: string): void => (nodes(view!.root).find((node) => node.tag === 'button' && text(node) === label)!.props.onClick as () => void)();
const row = (id: string): string => text(nodes(view!.root).find((node) => node.tag === 'button' && text(node).startsWith(JEV_QUERIES.find((d) => d.id === id)!.label))!);

beforeAll(async () => {
  /** Every other API method and method group answers an empty result. */
  const silent = new Proxy(async () => ({}), { get: () => async () => ({}) });
  const methods: Record<string, (...args: never[]) => Promise<unknown>> = {
    jevQueryOverrides: async () => { await held; await reading; if (readFails) throw new Error('Core is restarting'); return structuredClone(overrides); },
    setJevQuery: async (id: string, q: CustomJevQuestion | null) => { await storing; if (refused) throw new Error('A question needs wording'); if (q) overrides[id] = q; else delete overrides[id]; if (replyLost) throw new Error('Connection lost'); },
    jevRerunCount: async () => 0,
    directory: async () => [],
  };
  const core = new Proxy({}, { get: (_target, name) => methods[name as string] ?? (async () => undefined) });
  const chattypop = new Proxy({}, { get: (_target, name) => name === 'core' ? core : name === 'onEvent' ? () => () => {} : silent });
  vi.stubGlobal('window', { chattypop, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, getElementById: () => null });
  const output = tempDir();
  const fixture: Plugin = {
    name: 'jev-question-drafts-fixture',
    resolveId: (id) => id === SEG_BUTTONS ? id : /virtual-jev-question-drafts\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : id === SEG_BUTTONS ? 'export const SegGroup = (props) => props.children, SegButton = () => null;' : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, bundledPlugins(ROOT, 'node', NO_PLUGIN_SOURCE), solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: HARNESS } })],
    resolve: { alias: [
      { find: '@cujuju/solidjs-seg-buttons', replacement: SEG_BUTTONS },
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'jevQuestionDrafts.mjs' } } },
  });
  ({ mount, select, draftOf, refetch } = await import(pathToFileURL(join(output, 'jevQuestionDrafts.mjs')).href));
});

afterEach(() => view?.dispose());
afterAll(() => vi.unstubAllGlobals());

it('shows a saved wording that is read after its editor opened', async () => {
  select(THIRD);
  view = mount();
  answerOverrides();
  await expect.poll(wording).toBe(STORED);
  expect(status()).toBe('Edited · applies to new messages and runs');
});

it('keeps unsaved wording when another query or page is opened, and drops it on undo', () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  select(SECOND);
  expect(wording()).toBe(JEV_QUERIES[1]!.defaults.question);
  select(FIRST);
  expect(wording()).toBe(DRAFT);
  view.dispose();
  view = mount();
  expect(wording()).toBe(DRAFT);
  expect(status()).toBe('Unsaved changes');
  expect(row(FIRST)).toContain('unsaved changes');
  press('Undo changes');
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  expect(row(FIRST)).not.toContain('unsaved changes');
});

it('keeps no draft of wording put back by hand', () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  type(JEV_QUERIES[0]!.defaults.question);
  expect(status()).not.toBe('Unsaved changes');
  expect(draftOf(FIRST)).toBeUndefined();
});

it('keeps the old wording typed again while a new one is saved', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  press('Save');
  type(JEV_QUERIES[0]!.defaults.question);
  stored();
  await expect.poll(() => row(FIRST)).toContain('unsaved changes');
  expect(overrides[FIRST]!.question).toBe(DRAFT);
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  press('Undo changes');
  expect(wording()).toBe(DRAFT);
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
});

it('keeps the old wording typed again in an editor opened while a new one is saved', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  press('Save');
  select(SECOND);
  select(FIRST);
  type(JEV_QUERIES[0]!.defaults.question);
  stored();
  await expect.poll(() => row(FIRST)).toContain('unsaved changes');
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  press('Undo changes');
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
});

it('keeps the old wording typed again when the saved one can’t be read back', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  readFails = true;
  press('Save');
  type(JEV_QUERIES[0]!.defaults.question);
  stored();
  await expect.poll(status).toContain('Core is restarting');
  expect(draftOf(FIRST)?.question).toBe(JEV_QUERIES[0]!.defaults.question);
  type(DRAFT);
  type(JEV_QUERIES[0]!.defaults.question);
  readFails = false;
  await refetch();
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  expect(row(FIRST)).toContain('unsaved changes');
  press('Undo changes');
  expect(wording()).toBe(DRAFT);
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
});

it('keeps the old wording typed again while a lost read-back is tried once more', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  readFails = true;
  press('Save');
  await expect.poll(status).toContain('Core is restarting');
  readFails = false;
  let answer!: () => void;
  reading = new Promise((resolve) => { answer = resolve; });
  const reread = refetch();
  type(JEV_QUERIES[0]!.defaults.question);
  answer();
  reading = undefined;
  await reread;
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  expect(row(FIRST)).toContain('unsaved changes');
  press('Undo changes');
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
});

it('keeps no draft of wording put back while a save that was refused was under way', async () => {
  select(FIRST);
  view = mount();
  type('');
  let answered!: () => void;
  storing = new Promise((resolve) => { answered = resolve; });
  refused = true;
  press('Save');
  type(JEV_QUERIES[0]!.defaults.question);
  answered();
  await expect.poll(status).toContain('A question needs wording');
  refused = false;
  await expect.poll(() => draftOf(FIRST)).toBeUndefined();
});

it('keeps the old wording typed again when a save was stored but its reply was lost', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  replyLost = readFails = true;
  press('Save');
  type(JEV_QUERIES[0]!.defaults.question);
  stored();
  await expect.poll(status).toContain('Connection lost');
  replyLost = readFails = false;
  select(SECOND);
  select(FIRST);
  expect(status()).toBe('Unsaved changes');
  expect(row(FIRST)).toContain('unsaved changes');
  for (const label of ['Save', 'Undo changes']) {
    const button = nodes(view!.root).find((node) => node.tag === 'button' && text(node) === label);
    expect(button?.props.disabled).toBe(false);
  }
  type(DRAFT);
  type(JEV_QUERIES[0]!.defaults.question);
  await refetch();
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  expect(row(FIRST)).toContain('unsaved changes');
  press('Undo changes');
  expect(wording()).toBe(DRAFT);
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
});

it('keeps that wording when another query is saved before the edits are read again', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  replyLost = readFails = true;
  press('Save');
  type(JEV_QUERIES[0]!.defaults.question);
  stored();
  await expect.poll(status).toContain('Connection lost');
  replyLost = false;
  select(SECOND);
  type(STORED);
  press('Save');
  await expect.poll(status).toContain('Core is restarting');
  expect(draftOf(FIRST)?.question).toBe(JEV_QUERIES[0]!.defaults.question);
  readFails = false;
  await refetch();
  select(FIRST);
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  for (const id of [FIRST, SECOND]) {
    select(id);
    if (row(id).includes('unsaved changes')) press('Undo changes');
    press('Reset to default');
    await expect.poll(status).toBe('Back to the default.');
  }
});

it('drops the wording a reset discards when the default can’t be read back, but not wording typed since', async () => {
  select(FIRST);
  view = mount();
  readFails = true;
  type(DRAFT);
  press('Reset to default');
  await expect.poll(status).toContain('Core is restarting');
  expect(draftOf(FIRST)).toBeUndefined();
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
  type(DRAFT);
  let stored!: () => void;
  storing = new Promise((resolve) => { stored = resolve; });
  press('Reset to default');
  type(STORED);
  stored();
  await expect.poll(status).toContain('Core is restarting');
  readFails = false;
  await refetch();
  expect(wording()).toBe(STORED);
  expect(row(FIRST)).toContain('unsaved changes');
  press('Undo changes');
});

// Guard: moving the draft to the store must not change what Save and Reset do.
it('leaves no draft behind once it is saved or reset', async () => {
  select(FIRST);
  view = mount();
  type(DRAFT);
  press('Save');
  await expect.poll(status).toBe('Saved. It applies to new messages and runs from now on.');
  expect(overrides[FIRST]!.question).toBe(DRAFT);
  expect(row(FIRST)).toContain(', edited');
  type('Something else?');
  press('Reset to default');
  await expect.poll(status).toBe('Back to the default.');
  expect(wording()).toBe(JEV_QUERIES[0]!.defaults.question);
});
