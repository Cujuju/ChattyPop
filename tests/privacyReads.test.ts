// Answers read before privacy mode changed may name hidden places: the directory and the emoji row never show them after it.
import { createRequire } from 'node:module';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ArchiveMessage, DirectoryGuild } from '@shared/contract';
import { postedArchiveMessage } from '@shared/postedMessage';
import { acceptedMessage } from './postedMessageFixture';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
// The store build asks for 'solid-js', which node answers with the server build: give it the one above, or nothing tracks it.
vi.mock('solid-js/store', () => {
  const require = createRequire(import.meta.url);
  const browser = require.resolve('solid-js/dist/solid.cjs');
  require(browser);
  require.cache[require.resolve('solid-js')] = require.cache[browser];
  return require('solid-js/store/dist/store.cjs') as Record<string, unknown>;
});

interface Read<T> { resolve(value: T): void; reject(error: Error): void }
const env = vi.hoisted(() => ({ directory: [] as Read<unknown>[], emoji: [] as Read<unknown>[], privacy: [] as (() => void)[], message: null as ArchiveMessage | null }));
const deferred = (reads: Read<unknown>[]) => () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
vi.mock('@/api', () => ({ api: {
  core: {
    directory: deferred(env.directory), ownEmoji: deferred(env.emoji),
    messageWindow: async () => ({ items: [env.message], reachesNewest: true }), messagePage: async () => [], messagesByIds: async () => [],
  },
  discord: { expressions: async () => ({ emojis: [], stickers: [], packs: [] }) },
} }));
vi.mock('../src/renderer/src/state/events', () => ({
  onArchiveChange: () => () => undefined,
  onMessagePartsChanged: () => () => undefined,
  onAppEvent: (type: string, fn: () => void) => { if (type === 'privacy-changed') env.privacy.push(fn); return () => undefined; },
}));
vi.mock('@plugin-sdk/renderer/settings', () => ({ createSetting: (_key: string, init: unknown) => Object.assign([() => init, async () => undefined], { 2: { loaded: Promise.resolve() } }), sameIds: () => false }));
vi.mock('../src/renderer/src/state/dialogs', () => ({ failureNotice: () => () => undefined }));
vi.mock('../src/renderer/src/state/ui', () => ({ inCompanion: false, inPanelWindow: false }));
vi.mock('../src/renderer/src/state/chat', () => ({ chatSource: () => 'archive', setChatSource: () => undefined }));

// Renderer modules: imported by path so the node type-check doesn't follow them.
const load = async <T>(path: string): Promise<T> => (await import(path)) as T;
interface Directory { directory(): DirectoryGuild[]; refetchDirectory(): Promise<unknown> }
interface Expressions { frequentEmoji: { latest: { id: string }[] | undefined }; loadExpressions(guildId: string): void }
const DIRECTORY = '../src/renderer/src/state/directory';
interface Archive { archiveChannelId(): string | null; archiveState: { items: ArchiveMessage[] }; openArchive(channelId: string): Promise<void>; openRestoredArchive(listed: readonly { id: string }[]): void }
const ARCHIVE = '../src/renderer/src/state/archive';
const EXPRESSIONS = '../src/renderer/src/state/expressions';
const SCOPE = '../src/plugin-sdk/renderer/archiveScope';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const changePrivacy = (): void => env.privacy.forEach((changed) => changed());
const guild = (id: string): DirectoryGuild => ({ id, channels: [{ id: `${id}-channel` }] }) as unknown as DirectoryGuild;
const OPEN = guild('open'), HIDDEN = guild('hidden');
const OPEN_MESSAGE = postedArchiveMessage(acceptedMessage({ channelId: 'open-channel', text: 'hi', nonce: '1', files: [], replyTo: null, stickerId: null, gif: null }).message, '1');

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('reportError', vi.fn());
  env.directory.length = env.emoji.length = env.privacy.length = 0;
});

it('drops the servers read before a privacy change when the new read fails', async () => {
  const state = await load<Directory>(DIRECTORY);
  const scope = await load<{ archiveGuild(channelId: string): string | undefined }>(SCOPE);
  env.directory[0]!.resolve([OPEN, HIDDEN]);
  await settle();
  changePrivacy();
  env.directory[1]!.reject(new Error('core failed'));
  await settle();
  expect(state.directory()).toEqual([]);
  expect(scope.archiveGuild('hidden-channel')).toBeUndefined();

  void state.refetchDirectory();
  env.directory[2]!.resolve([OPEN]);
  await settle();
  void state.refetchDirectory();
  env.directory[3]!.reject(new Error('core failed'));
  await settle();
  expect(state.directory().map((g) => g.id)).toEqual(['open']);
});

it.each([['stays open, its messages back,', [OPEN], 'open-channel', 1], ['closes', [], null, 0]] as const)(
  'an open chat %s once the server list can be read again after a failed read', async (_what, listed, channelId, messages) => {
    const state = await load<Directory>(DIRECTORY);
    const archive = await load<Archive>(ARCHIVE);
    env.message = OPEN_MESSAGE;
    env.directory[0]!.resolve([OPEN]);
    await settle();
    await archive.openArchive('open-channel');
    expect(archive.archiveState.items).toHaveLength(1);
    changePrivacy();
    env.directory.slice(1).forEach((read) => read.reject(new Error('core failed')));
    await settle();
    expect([archive.archiveChannelId(), archive.archiveState.items]).toEqual(['open-channel', []]);

    void state.refetchDirectory();
    env.directory.at(-1)!.resolve([...listed]);
    await settle();
    expect([archive.archiveChannelId(), archive.archiveState.items.length]).toEqual([channelId, messages]);
  });

it('opens the first visible channel with its messages when a privacy change hides the open one', async () => {
  const state = await load<Directory>(DIRECTORY);
  const archive = await load<Archive>(ARCHIVE);
  const { createEffect, createRoot } = await import('solid-js');
  env.message = OPEN_MESSAGE;
  env.directory[0]!.resolve([HIDDEN, OPEN]);
  await settle();
  await archive.openArchive('hidden-channel');
  // As the Archive view does.
  const stop = createRoot((dispose) => (createEffect(() => archive.openRestoredArchive(state.directory().flatMap((g) => g.channels))), dispose));
  changePrivacy();
  env.directory.slice(1).forEach((read) => read.resolve([OPEN]));
  await settle();
  expect([archive.archiveChannelId(), archive.archiveState.items.length]).toEqual(['open-channel', 1]);
  stop();
});

it('keeps the messages of a chat opened after the privacy change when the server list cannot be read', async () => {
  await load<Directory>(DIRECTORY);
  const archive = await load<Archive>(ARCHIVE);
  env.message = OPEN_MESSAGE;
  env.directory[0]!.resolve([OPEN]);
  await settle();
  await archive.openArchive('open-channel');
  changePrivacy();
  await archive.openArchive('open-channel');
  env.directory.slice(1).forEach((read) => read.reject(new Error('core failed')));
  await settle();
  expect(archive.archiveState.items).toHaveLength(1);
});

it('keeps the channel scope of a superseded directory read out', async () => {
  await load<Directory>(DIRECTORY);
  const scope = await load<{ archiveGuild(channelId: string): string | undefined }>(SCOPE);
  changePrivacy();
  env.directory[1]!.resolve([OPEN]);
  await settle();
  env.directory[0]!.resolve([OPEN, HIDDEN]);
  await settle();
  expect(scope.archiveGuild('open-channel')).toBe('open');
  expect(scope.archiveGuild('hidden-channel')).toBeUndefined();
});

it('drops frequently used emoji read before a privacy change, one that begins in the same turn included', async () => {
  const state = await load<Expressions>(EXPRESSIONS);
  state.loadExpressions('open');
  changePrivacy();
  expect(env.emoji).toHaveLength(2);
  env.emoji[0]!.resolve([{ id: 'private' }]);
  await settle();
  expect(state.frequentEmoji.latest).toBeUndefined();
  env.emoji[1]!.resolve([{ id: 'private' }, { id: 'shared' }]);
  await settle();
  changePrivacy();
  expect(state.frequentEmoji.latest).toBeUndefined();
  env.emoji[2]!.resolve([{ id: 'shared' }]);
  await settle();
  expect(state.frequentEmoji.latest).toEqual([{ id: 'shared' }]);
});
