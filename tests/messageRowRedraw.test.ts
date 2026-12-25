// A message row redraws only what changed in its message: its text, players and opened spoilers outlast a rebuilt list and a reaction.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MS_PER_MIN, MS_PER_S } from '@shared/units';
import type { ArchiveAttachment, ArchiveEmbed, ArchiveMessage } from '@shared/contract';
import { NO_PLUGIN_SOURCE, bundledPlugins } from '../bundledPlugins';
import { tempDir } from './helpers';
import type { TestNode } from './sectionSplitHarness';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-message-row.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const ADAPTER = 'test:message-row-adapter';
const WEB = 'test:message-row-web';
const ENTRY_SOURCE = `
import { createSignal } from 'solid-js';
import { MessageRow } from '@/panels/chat/MessageRow';
import { InlineMarkdown } from '@/ui/Markdown';
import { node, render } from '${HARNESS}';
export { setNow } from '@/state/clock';
export function mountRow(message, density) {
  const [row, setRow] = createSignal({ message });
  const root = node('root');
  const dispose = render(() => <MessageRow message={row().message} grouped={false} density={density} focused={false} />, root);
  return { root, dispose, draw: (next) => setRow({ message: next }) };
}
export function mountLine(message) {
  const [row, setRow] = createSignal({ message });
  const root = node('root');
  const dispose = render(() => <InlineMarkdown text={row().message.content} />, root);
  return { root, dispose, draw: (next) => setRow({ message: next }) };
}
`;

interface View {
  root: TestNode;
  dispose(): void;
  /** Draws `message` from a new row object, as a rebuilt list does. */
  draw(message: ArchiveMessage): void;
}
let mountRow: (message: ArchiveMessage, density: 'cozy' | 'compact') => View;
let mountLine: (message: ArchiveMessage) => View;
let setNow: (ms: number) => void;
const views: View[] = [];
const open = (view: View): View => { views.push(view); return view; };
const nodes = (node: TestNode): TestNode[] => [node, ...node.children.flatMap(nodes)];
const tagged = (view: View, tag: string): TestNode[] => nodes(view.root).filter((node) => node.tag === tag);
const text = (node: TestNode): string => node.text + node.children.map(text).join('');
/** Nodes drawn before that the row no longer holds; an empty text node only marks where a part would go. */
const replaced = (drawn: TestNode[], view: View): string[] => {
  const now = new Set(nodes(view.root));
  return drawn.filter((node) => !now.has(node) && (node.tag !== '#text' || node.text !== '')).map((node) => node.tag);
};
const click = (node: TestNode | undefined): void => (node!.props.onClick as () => void)();
const cover = (view: View): TestNode | undefined => tagged(view, 'button').find((node) => String(node.props['aria-label']).startsWith('Spoiler: show'));

const video = (id: string): ArchiveAttachment => ({
  id, filename: `${id}.mp4`, contentType: 'video/mp4', size: 1, width: 640, height: 360, sha256: id.padStart(64, '0'), storedExt: 'mp4', storedBytes: 1,
  compressed: false, status: 'stored', description: null, spoiler: false, animated: false, removed: false, notes: [],
});
const EMBED: ArchiveEmbed = {
  type: 'link', url: 'https://example.com/post', title: 'Post', description: null, color: null, provider: null, author: null, thumbnailUrl: null, thumbnailSize: null,
  imageUrl: null, imageSize: null, videoUrl: null, videoSize: null, footer: null,
};
const MESSAGE: ArchiveMessage = {
  id: '1', channelId: '10', ts: 0, editedTs: null, deletedAt: null, prunedAt: null, content: 'Hello **there** ||https://example.com/post||',
  author: { id: '2', name: 'Member', username: 'member', avatar: null, color: null, gradient: null, font: null, decoration: null, roleIcon: null, tag: null, app: null },
  replyToId: null, reply: null, reactions: [], mentions: {}, mentionIds: [], mentionRoleIds: [], mentionsEveryone: false, embeds: [EMBED], stickers: [], revisions: [],
  attachments: [video('3'), video('4')], notes: [], annotations: [], labels: [], flags: 0, applicationId: null, components: [], interaction: null, poll: null, pollResult: null,
};
/** The message under a reaction still on its way (state/optimistic.ts): a new object whose other parts are the same. */
const reacted = (message: ArchiveMessage): ArchiveMessage => ({ ...message, reactions: [{ emoji: { id: null, name: '👍', animated: false }, count: 1, me: true }] });

beforeAll(async () => {
  class FakeElement {}
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null, hasFocus: () => true, documentElement: { dataset: {} } });
  vi.stubGlobal('location', new URL('http://127.0.0.1/index.html'));
  vi.stubGlobal('fetch', async () => Response.json([]));
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const output = tempDir();
  const fixture: Plugin = {
    name: 'message-row-fixture',
    resolveId: (id) => id === ADAPTER || id === WEB ? id : /virtual-message-row\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : id === ADAPTER ? `
      export * from '${HARNESS}';
      import { createElement as element } from '${HARNESS}';
      export const createElement = tag => { const n = element(tag); n.style = {}; n.querySelectorAll = () => []; n.addEventListener = n.removeEventListener = () => {}; return n; };
    ` : id === WEB ? `
      import { splitProps } from 'solid-js';
      import { createElement, spread } from '${ADAPTER}';
      export { render } from '${HARNESS}';
      export const isServer = false, Portal = () => null, delegateEvents = () => {}, renderToString = () => '';
      export const Dynamic = (props) => { const [own, rest] = splitProps(props, ['component']); const n = createElement(own.component); spread(n, rest, false); return n; };
    ` : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, bundledPlugins(ROOT, 'browser', NO_PLUGIN_SOURCE), solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: ADAPTER } })],
    resolve: { alias: [
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: WEB },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'messageRow.mjs' } } },
  });
  ({ mountRow, mountLine, setNow } = await import(pathToFileURL(join(output, 'messageRow.mjs')).href));
});

afterEach(() => views.splice(0).forEach((view) => view.dispose()));
afterAll(() => vi.unstubAllGlobals());

describe.each(['cozy', 'compact'] as const)('a %s row', (density) => {
  it('keeps every drawn node when the list around it is rebuilt', () => {
    const view = open(mountRow(MESSAGE, density));
    const drawn = nodes(view.root);
    expect(text(view.root)).toContain('Hello there');
    expect(tagged(view, 'video')).toHaveLength(2);
    view.draw(MESSAGE);
    expect(replaced(drawn, view)).toEqual([]);
  });

  it('works out nothing again for an unchanged message', () => {
    let reads = 0;
    const counted = new Proxy(MESSAGE, { get: (target, key) => { reads++; return Reflect.get(target, key); } });
    const view = open(mountRow(counted, density));
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    view.draw(counted);
    expect(reads).toBe(0);
  });

  it('keeps its text and players when the message gets a reaction', () => {
    const view = open(mountRow(MESSAGE, density));
    const drawn = nodes(view.root);
    view.draw(reacted(MESSAGE));
    expect(text(view.root)).toContain('👍');
    expect(replaced(drawn, view)).toEqual([]);
  });

  it('keeps an opened spoiler open until the spoiler itself changes', () => {
    const view = open(mountRow(MESSAGE, density));
    click(cover(view));
    expect(cover(view)).toBeUndefined();
    view.draw(MESSAGE);
    view.draw(reacted(MESSAGE));
    expect(cover(view)).toBeUndefined();
    view.draw({ ...MESSAGE, id: '5' });
    expect(cover(view)).toBeDefined();
  });

  it('draws an edit and a removed attachment', () => {
    const view = open(mountRow(MESSAGE, density));
    const [, second] = tagged(view, 'video');
    view.draw({ ...MESSAGE, content: 'Edited', attachments: [MESSAGE.attachments[1]!] });
    expect(text(view.root)).toContain('Edited');
    expect(text(view.root)).not.toContain('Hello');
    expect(tagged(view, 'video').map((node) => node.props['src'])).toEqual([second!.props['src']]);
  });
});

it('keeps a one-line preview when the same text is read again', () => {
  const view = open(mountLine(MESSAGE));
  const drawn = nodes(view.root);
  view.draw(reacted(MESSAGE));
  expect(replaced(drawn, view)).toEqual([]);
  view.draw({ ...MESSAGE, content: 'Edited\nline' });
  expect(text(view.root)).toBe('Edited line');
});

it('keeps a relative time current without a redraw', () => {
  setNow(0);
  const view = open(mountLine({ ...MESSAGE, content: `<t:${(5 * MS_PER_MIN) / MS_PER_S}:R>` }));
  const later = new Intl.RelativeTimeFormat([], { numeric: 'auto' });
  expect(text(view.root)).toBe(later.format(5, 'minute'));
  setNow(3 * MS_PER_MIN);
  expect(text(view.root)).toBe(later.format(2, 'minute'));
});
