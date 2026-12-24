// Settings → Archive's channel lists over the real directory store: a directory read must not replace their rows.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppEvent, DirectoryGuild } from '@shared/contract';
import { DM_CHANNEL_TYPE, DM_GUILD_ID, byDmActivity } from '@shared/discord';
import { SETTINGS_KEYS } from '@shared/settings';
import { NO_PLUGIN_SOURCE, bundledPlugins } from '../bundledPlugins';
import { tempDir } from './helpers';
import type { TestNode } from './sectionSplitHarness';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-settings-channel-rows.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const ENTRY_SOURCE = `
import { ChannelHistoryControls } from '@/views/settings/ChannelHistoryControls';
import { ReverifyControls } from '@/views/settings/ReverifyControls';
import { node, render } from '${HARNESS}';
const LISTS = { history: ChannelHistoryControls, reverify: ReverifyControls };
export function mount(list) {
  const root = node('root');
  const List = LISTS[list];
  return { root, dispose: render(() => <List />, root) };
}
`;
const CHANNEL = '400000000000000001';
const QUIET_CHANNEL = '400000000000000002';
/** Two DMs with one name; the directory lists the one with the newest message first. */
const DMS = ['500000000000000001', '500000000000000002'] as const;
const dmLastMessage = new Map<string, string>([[DMS[0], '600000000000000002'], [DMS[1], '600000000000000001']]);
type List = 'history' | 'reverify';
/** The controls each list draws for the two channels, in order. */
const CONTROL_IDS: Record<List, string[]> = {
  history: [`history-${CHANNEL}-amount`, `history-${CHANNEL}-unit`, `history-${QUIET_CHANNEL}-unit`],
  reverify: [`reverify-${CHANNEL}`, `reverify-${QUIET_CHANNEL}`],
};

let mount: (list: List) => { root: TestNode; dispose(): void };
let listener: (event: AppEvent) => void;
/** A live message counts up; the count is in the name too, so a row shows which read it has. */
let messageCount = 1;
const name = (): string => `general-${messageCount}`;
const directory = (): DirectoryGuild[] => [{
  id: DM_GUILD_ID, name: 'Direct messages', icon: null, hideInPrivacy: false,
  channels: DMS.map((id) => ({
    id, guildId: DM_GUILD_ID, name: 'Sam', kind: DM_CHANNEL_TYPE, parentId: null, optedIn: true,
    messageCount, newCount: 0, notableCount: 0, mentionCount: 0, lastTs: null,
    localAiOnly: false, textTier: null, hideInPrivacy: false, icon: null, peer: null, dm: { lastMessageId: dmLastMessage.get(id)! },
  })).sort(byDmActivity),
} as unknown as DirectoryGuild, {
  id: '100000000000000001', name: 'Server', icon: null, hideInPrivacy: false,
  channels: [CHANNEL, QUIET_CHANNEL].map((id) => ({
    id, guildId: '100000000000000001', name: id === CHANNEL ? name() : 'quiet', kind: 0, parentId: null, optedIn: true,
    messageCount, newCount: 0, notableCount: 0, mentionCount: 0, lastTs: null,
    localAiOnly: false, textTier: null, hideInPrivacy: false, icon: null, peer: null, dm: null,
  })),
} as unknown as DirectoryGuild];
const nodes = (node: TestNode): TestNode[] => [node, ...node.children.flatMap(nodes)];
const text = (node: TestNode): string => node.text + node.children.map(text).join('');

beforeAll(async () => {
  const stored = { [SETTINGS_KEYS.archive]: { channelBackfillHistory: { [CHANNEL]: { unit: 'days', amount: 36 } }, reverifyChannelIds: [CHANNEL] } };
  /** Every other API method and method group answers an empty result. */
  const silent = new Proxy(async () => ({}), { get: () => async () => ({}) });
  const core = new Proxy({}, { get: (_target, name) => async (key: string) =>
    name === 'directory' ? directory() : name === 'getSetting' ? (stored as Record<string, unknown>)[key] : undefined });
  const onEvent = (fn: typeof listener) => { listener = fn; return () => {}; };
  const chattypop = new Proxy({}, { get: (_target, name) => name === 'core' ? core : name === 'onEvent' ? onEvent : silent });
  vi.stubGlobal('window', { chattypop, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('location', { search: '' });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, getElementById: () => null });
  const output = tempDir();
  const fixture: Plugin = {
    name: 'settings-channel-rows-fixture',
    resolveId: (id) => /virtual-settings-channel-rows\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => id === ENTRY ? ENTRY_SOURCE : undefined,
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, bundledPlugins(ROOT, 'node', NO_PLUGIN_SOURCE), solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: HARNESS } })],
    resolve: { alias: [
      { find: '@plugin-sdk', replacement: join(ROOT, 'src/plugin-sdk') },
      { find: '@shared', replacement: join(ROOT, 'src/shared') },
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/store$/, replacement: join(ROOT, 'node_modules/solid-js/store/dist/store.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'settingsChannelRows.mjs' } } },
  });
  ({ mount } = await import(pathToFileURL(join(output, 'settingsChannelRows.mjs')).href));
});

afterAll(() => vi.unstubAllGlobals());

it.each<List>(['history', 'reverify'])('keeps every %s row and its controls when a live message updates the directory', async (list) => {
  const view = mount(list);
  try {
    const controls = (): TestNode[] => nodes(view.root).filter((node) => CONTROL_IDS[list].includes(node.props.id as string));
    await expect.poll(() => text(view.root)).toContain(name());
    const before = controls();
    expect(before.map((node) => node.props.id)).toEqual(CONTROL_IDS[list]);
    messageCount++;
    listener({ type: 'archive-changed', changes: { [CHANNEL]: ['messages', 'names'] }, insertOnlyChannelIds: [] } as unknown as AppEvent);
    await expect.poll(() => text(view.root)).toContain(name());
    expect(controls().map((node, i) => node === before[i])).toEqual(before.map(() => true));
  } finally {
    view.dispose();
  }
});

it.each<List>(['history', 'reverify'])('leaves %s rows where they are when a message makes another DM the newest', async (list) => {
  const view = mount(list);
  try {
    const order = (): string[] => nodes(view.root).map((node) => String(node.props.id ?? '')).filter((id) => DMS.some((dm) => id.includes(dm)));
    await expect.poll(() => text(view.root)).toContain(name());
    const before = order();
    expect(before).toHaveLength(DMS.length);
    messageCount++;
    const [newer, older] = [...DMS].sort((a, b) => byDmActivity({ id: a, dm: { lastMessageId: dmLastMessage.get(a)! } }, { id: b, dm: { lastMessageId: dmLastMessage.get(b)! } })) as [string, string];
    dmLastMessage.set(older, String(BigInt(dmLastMessage.get(newer)!) + 1n));
    listener({ type: 'archive-changed', changes: { [older]: ['messages', 'names'] }, insertOnlyChannelIds: [] } as unknown as AppEvent);
    await expect.poll(() => text(view.root)).toContain(name());
    expect(order()).toEqual(before);
  } finally {
    view.dispose();
  }
});
