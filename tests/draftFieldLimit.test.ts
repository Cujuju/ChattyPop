// The message field at its length limit: a longer text can only get shorter, and a paste goes in as far as it fits.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DISCORD_TEXT_MAX } from '@shared/discord';
import { NO_PLUGIN_SOURCE, bundledPlugins } from '../bundledPlugins';
import { tempDir } from './helpers';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-draft-field.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const ADAPTER = 'test:draft-field-adapter';
const DOM = 'test:draft-field-dom';
const SPELLING = 'test:draft-field-spelling';
const ENTRY_SOURCE = `
import { createSignal } from 'solid-js';
import { EmojiTextField } from '@/ui/DraftField';
import { node, render } from '${HARNESS}';
export function mount(initial) {
  const [text, setText] = createSignal(initial);
  const root = node('root');
  let handle;
  const dispose = render(() => <EmojiTextField ref={(h) => (handle = h)} label="Edit message" placeholder="" textKey="1" text={text} setText={setText} picked={() => new Map()} />, root);
  return { handle, dispose, text, on: root.children[0].props };
}
`;

type Listener = (event: Record<string, unknown>) => void;
interface View {
  handle: { value: string; setSelectionRange(start: number, end: number): void; replaceText(text: string): void };
  dispose(): void;
  text(): string;
  on: Record<'onInput' | 'onBeforeInput' | 'onPaste' | 'onDrop' | 'onCompositionStart' | 'onCompositionEnd', Listener>;
}
/** The page's one field: its text, and the selection as offsets in it. */
interface Field { draft: string }
const selection = { field: null as Field | null, start: 0, end: 0 };
let mount: (text: string) => View;
const views: View[] = [];

/** What the browser does: `beforeinput` may refuse the edit, else the field changes and `input` follows. */
function edit(view: View, inputType: string, data: string | null, start = selection.start, end = selection.end): void {
  let refused = false;
  const event = { inputType, data, isComposing: false, get defaultPrevented() { return refused; }, preventDefault: () => { refused = true; } };
  view.on.onBeforeInput(event);
  if (refused) return;
  const field = selection.field!;
  field.draft = field.draft.slice(0, start) + (data ?? '') + field.draft.slice(end);
  selection.start = selection.end = start + (data?.length ?? 0);
  view.on.onInput(event);
}
const backspace = (view: View): void => edit(view, 'deleteContentBackward', null, selection.start === selection.end ? selection.start - 1 : selection.start);
const type = (view: View, text: string): void => edit(view, 'insertText', text);
/** An input method's composition over the selection: each step replaces the one before, in the DOM only. */
function compose(view: View, steps: string[]): void {
  const field = selection.field!;
  const start = selection.start;
  view.on.onCompositionStart({});
  for (const step of steps) {
    field.draft = field.draft.slice(0, start) + step + field.draft.slice(selection.end);
    selection.start = selection.end = start + step.length;
    view.on.onInput({ inputType: 'insertCompositionText', data: step, isComposing: true });
  }
  view.on.onCompositionEnd({});
}
const undo = (view: View): void => view.on.onBeforeInput({ inputType: 'historyUndo', data: null, isComposing: false, defaultPrevented: false, preventDefault() {} });
const paste = (view: View, text: string): void => view.on.onPaste({ defaultPrevented: false, preventDefault() {}, clipboardData: { getData: () => text } });
const drop = (view: View, text: string): void => view.on.onDrop({ defaultPrevented: false, preventDefault() {}, dataTransfer: { getData: () => text } });

/** A focused field holding `text`, the caret at its end. */
function open(text: string): View {
  const view = mount(text);
  views.push(view);
  view.handle.setSelectionRange(text.length, text.length);
  return view;
}

beforeAll(async () => {
  const part = (draft = '') => ({ draft, childNodes: [] as { draft: string }[], setAttribute() {}, append(...nodes: { draft: string }[]) { this.childNodes.push(...nodes); }, get innerHTML() { return this.childNodes.map((n) => n.draft).join(''); } });
  vi.stubGlobal('draftSelection', selection);
  vi.stubGlobal('window', {
    addEventListener() {}, removeEventListener() {},
    getSelection: () => ({ rangeCount: 1, anchorNode: selection.field, focusNode: selection.field, getRangeAt: () => ({ startContainer: selection.field, startOffset: selection.start, endContainer: selection.field, endOffset: selection.end }) }),
  });
  vi.stubGlobal('document', {
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null, hasFocus: () => true, documentElement: { dataset: {} },
    createElement: (tag: string) => Object.assign(part(), tag === 'img' ? { setAttribute(this: Field, name: string, value: string) { if (name === 'data-draft-emoji') this.draft = value; } } : {}),
    createTextNode: (text: string) => part(text),
    get activeElement() { return selection.field; },
  });
  vi.stubGlobal('location', new URL('http://127.0.0.1/index.html'));
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('fetch', async () => Response.json([]));
  const output = tempDir();
  const fixture: Plugin = {
    name: 'draft-field-fixture',
    resolveId: (id) => [ADAPTER, DOM, SPELLING].includes(id) ? id : /virtual-draft-field\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : id === ADAPTER ? `
      export * from '${HARNESS}';
      import { createElement as element } from '${HARNESS}';
      export const createElement = (tag) => { const n = element(tag); n.draft = ''; n.replaceChildren = (...c) => { n.draft = c.map((x) => x.draft).join(''); }; Object.defineProperty(n, 'innerHTML', { get: () => n.draft }); draftSelection.field = n; return n; };
    ` : id === DOM ? `
      export const readDraftField = (field) => field.draft;
      export const draftFieldOffset = (field, node, offset) => offset;
      export const selectDraftField = (field, start, end) => { draftSelection.start = start; draftSelection.end = end; };
    ` : id === SPELLING ? 'export const draftFieldSpelling = () => ({ update() {}, typed() {}, onClick() {}, onContextMenu() {} });' : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, bundledPlugins(ROOT, 'browser', NO_PLUGIN_SOURCE), solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: ADAPTER } })],
    resolve: { alias: [
      { find: './draftFieldDom', replacement: DOM }, { find: './draftFieldSpelling', replacement: SPELLING },
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'draftField.mjs' } } },
  });
  ({ mount } = await import(pathToFileURL(join(output, 'draftField.mjs')).href));
});

afterEach(() => views.splice(0).forEach((view) => view.dispose()));
afterAll(() => vi.unstubAllGlobals());

/** A message sent with Nitro's longer limit. */
const OVER = 'a'.repeat(DISCORD_TEXT_MAX + 600);

it('lets a text over the limit shrink, and never grow', () => {
  const view = open(OVER);
  backspace(view);
  backspace(view);
  expect(view.text()).toBe(OVER.slice(2));
  view.handle.setSelectionRange(0, 20);
  backspace(view);
  expect(view.text()).toBe(OVER.slice(22));
  type(view, 'b');
  paste(view, 'b');
  view.handle.replaceText('b');
  expect(view.text()).toBe(OVER.slice(22));
  view.handle.setSelectionRange(0, 5);
  type(view, 'b');
  expect(view.text()).toBe(`b${OVER.slice(27)}`);
});

it('lets composed text replace a selection in a text over the limit, as one undo step', () => {
  const view = open(OVER);
  view.handle.setSelectionRange(0, 10);
  compose(view, ['n', 'ni', 'nih', '\u65e5\u672c']);
  expect(view.text()).toBe(`\u65e5\u672c${OVER.slice(10)}`);
  undo(view);
  expect(view.text()).toBe(OVER);
  // Composed at the end, it would make the text longer.
  view.handle.setSelectionRange(OVER.length, OVER.length);
  compose(view, ['n', 'ni']);
  expect(view.text()).toBe(OVER);
});

it('puts back the replaced text when the composed text does not fit', () => {
  const view = open(OVER);
  view.handle.setSelectionRange(4, 5);
  compose(view, ['n', 'ni', '\u65e5\u672c']);
  expect(view.text()).toBe(OVER);
  expect(view.handle.value).toBe(OVER);
  expect([selection.start, selection.end]).toEqual([4, 5]);
});

it.each([['paste', paste], ['drop', drop]])('takes as much of a %s as fits', (_name, insert) => {
  const view = open('a'.repeat(DISCORD_TEXT_MAX - 3));
  insert(view, 'bcdef');
  expect(view.text()).toBe(`${'a'.repeat(DISCORD_TEXT_MAX - 3)}bcd`);
  insert(view, 'more');
  expect(view.text()).toHaveLength(DISCORD_TEXT_MAX);
});

it('ends a cut paste before an emoji that does not fit whole', () => {
  const start = 'a'.repeat(DISCORD_TEXT_MAX - 4);
  const custom = open(start);
  paste(custom, 'bc<:pog:100000000000000001>');
  expect(custom.text()).toBe(`${start}bc`);
  const unicode = open(start);
  paste(unicode, 'bcd\u{1F389}');
  expect(unicode.text()).toBe(`${start}bcd`);
});

it('puts a picked emoji in whole or not at all', () => {
  const start = 'a'.repeat(DISCORD_TEXT_MAX - 4);
  const view = open(start);
  view.handle.replaceText('<:pog:100000000000000001>');
  expect(view.text()).toBe(start);
});
