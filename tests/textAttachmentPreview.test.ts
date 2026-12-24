// A text attachment's card in the log: how much of the file it draws, and when it offers the rest.
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ArchiveAttachment } from '@shared/contract';
import { TEXT_COLLAPSED_LINES, TEXT_EXPANDED_LINES, TEXT_PREVIEW_COLUMNS, textPreviewLength } from '@shared/textFiles';
import { NO_PLUGIN_SOURCE, bundledPlugins } from '../bundledPlugins';
import { tempDir } from './helpers';
import type { TestNode } from './sectionSplitHarness';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-text-attachment.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const DIALOG = 'test:text-attachment-dialog';
const ENTRY_SOURCE = `
import { TextAttachment } from '@/panels/chat/TextAttachment';
import { node, render } from '${HARNESS}';
export function mount(attachment) {
  const root = node('root');
  const dispose = render(() => <TextAttachment attachment={attachment} onUnreadable={() => {}} />, root);
  return { root, dispose };
}
`;

interface View {
  root: TestNode;
  dispose(): void;
}
let mount: (attachment: ArchiveAttachment) => View;
let file = '';
const views: View[] = [];
const nodes = (node: TestNode): TestNode[] => [node, ...node.children.flatMap(nodes)];
const text = (node: TestNode): string => node.text + node.children.map(text).join('');
const codes = (view: View): string[] => nodes(view.root).filter((node) => node.tag === 'pre').map((pre) => text(pre).replace(/\n$/, ''));
const button = (view: View, label: string): TestNode | undefined => nodes(view.root).find((node) => node.tag === 'button' && text(node).startsWith(label));
const press = (view: View, label: string): void => (button(view, label)!.props.onClick as () => void)();

/** The card of a file holding `content`, once its code is drawn. */
async function open(content: string, filename = 'export.json'): Promise<View> {
  file = content;
  const view = mount({
    id: '1', filename, contentType: 'text/plain', size: content.length, width: null, height: null, sha256: 'a'.repeat(64), storedExt: 'txt', storedBytes: content.length,
    compressed: false, status: 'stored', description: null, spoiler: false, animated: false, removed: false, notes: [],
  });
  views.push(view);
  await expect.poll(() => codes(view).length).toBe(1);
  return view;
}

beforeAll(async () => {
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null, hasFocus: () => true, documentElement: { dataset: {} } });
  vi.stubGlobal('location', new URL('http://127.0.0.1/index.html'));
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('fetch', async (url: string) => String(url).includes('installed') ? Response.json([]) : new Response(file));
  const output = tempDir();
  const fixture: Plugin = {
    name: 'text-attachment-fixture',
    resolveId: (id) => id === DIALOG ? id : /virtual-text-attachment\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : id === DIALOG ? 'export const ModalDialog = (props) => props.children;' : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, bundledPlugins(ROOT, 'browser', NO_PLUGIN_SOURCE), solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: HARNESS } })],
    resolve: { alias: [
      { find: '@/ui/ModalDialog', replacement: DIALOG },
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'textAttachment.mjs', codeSplitting: false } } },
  });
  ({ mount } = await import(pathToFileURL(join(output, 'textAttachment.mjs')).href));
});

afterEach(() => views.splice(0).forEach((view) => view.dispose()));
afterAll(() => vi.unstubAllGlobals());

it('draws no more of a one-line file than the preview has room for, and offers the rest', async () => {
  const content = JSON.stringify(Array.from({ length: 1_000 }, (_, id) => ({ id, name: `item ${id}` })));
  const view = await open(content);
  expect(codes(view)).toEqual([content.slice(0, textPreviewLength(TEXT_COLLAPSED_LINES))]);
  expect(text(button(view, 'Expand')!)).toBe('Expand');
  press(view, 'Expand');
  await expect.poll(() => codes(view)).toEqual([content.slice(0, textPreviewLength(TEXT_EXPANDED_LINES))]);
  press(view, 'View whole file');
  await expect.poll(() => codes(view)[1]).toBe(content);
  expect(codes(view)[0]).toHaveLength(textPreviewLength(TEXT_EXPANDED_LINES));
});

it('colors only the lines it draws, as the whole file colors them', async () => {
  const content = Array.from({ length: 300 }, (_, i) => `/* ${i} */ const value${i} = "text"; // note`).join('\n');
  const view = await open(content, 'app.ts');
  expect(codes(view)).toEqual([content.split('\n').slice(0, TEXT_COLLAPSED_LINES).join('\n')]);
  const { highlightLines } = await import('../src/renderer/src/ui/highlight');
  const drawn = nodes(view.root).find((node) => node.tag === 'code')!;
  const runs = nodes(drawn).filter((node) => node.tag === 'span' && node.children.every((child) => child.tag === '#text')).map((node) => [text(node), (node.props.style as { color?: string } | undefined)?.color]);
  expect(runs).toEqual((await highlightLines(content, 'typescript')).slice(0, TEXT_COLLAPSED_LINES).flat().map((run) => [run.content, run.color]));
  expect(text(button(view, 'Expand')!)).toBe(`Expand (${TEXT_EXPANDED_LINES} of 300 lines)`);
});

it('shows lines a little wider than the card whole', async () => {
  const lines = Array.from({ length: TEXT_COLLAPSED_LINES }, (_, i) => `${i}`.padEnd(TEXT_PREVIEW_COLUMNS + 20, '.'));
  const view = await open([...lines, 'the next line'].join('\n'), 'notes.txt');
  expect(codes(view)).toEqual([lines.join('\n')]);
});

it('shows a short file whole, with no controls', async () => {
  const view = await open('{\n  "a": 1\n}');
  expect(codes(view)).toEqual(['{\n  "a": 1\n}']);
  expect(nodes(view.root).filter((node) => node.tag === 'button' && node.props['aria-expanded'] !== undefined)).toEqual([]);
});

it('counts columns by the width the card is drawn at', () => {
  const sizes = readFileSync(join(ROOT, 'src/renderer/src/theme/sizes.css'), 'utf8');
  expect(Number(/--cp-text-attachment-columns: (\d+);/.exec(sizes)?.[1])).toBe(TEXT_PREVIEW_COLUMNS);
});
