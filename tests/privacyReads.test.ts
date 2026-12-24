// Answers read before privacy mode changed may name hidden places: the directory and the emoji row never show them after it.
import { createRequire } from 'node:module';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DirectoryGuild } from '@shared/contract';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);

interface Read<T> { resolve(value: T): void; reject(error: Error): void }
const env = vi.hoisted(() => ({ directory: [] as Read<unknown>[], emoji: [] as Read<unknown>[], privacy: [] as (() => void)[] }));
const deferred = (reads: Read<unknown>[]) => () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
vi.mock('@/api', () => ({ api: {
  core: { directory: deferred(env.directory), ownEmoji: deferred(env.emoji) },
  discord: { expressions: async () => ({ emojis: [], stickers: [], packs: [] }) },
} }));
vi.mock('../src/renderer/src/state/events', () => ({
  onArchiveChange: () => undefined,
  onAppEvent: (type: string, fn: () => void) => { if (type === 'privacy-changed') env.privacy.push(fn); return () => undefined; },
}));
vi.mock('@plugin-sdk/renderer/settings', () => ({ createSetting: (_key: string, init: unknown) => [() => init, async () => undefined], sameIds: () => false }));
vi.mock('../src/renderer/src/state/dialogs', () => ({ failureNotice: () => () => undefined }));

// Renderer modules: imported by path so the node type-check doesn't follow them.
const load = async <T>(path: string): Promise<T> => (await import(path)) as T;
interface Directory { directory(): DirectoryGuild[]; refetchDirectory(): Promise<unknown> }
interface Expressions { frequentEmoji: { latest: { id: string }[] | undefined }; loadExpressions(guildId: string): void }
const DIRECTORY = '../src/renderer/src/state/directory';
const EXPRESSIONS = '../src/renderer/src/state/expressions';
const SCOPE = '../src/plugin-sdk/renderer/archiveScope';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const changePrivacy = (): void => env.privacy.forEach((changed) => changed());
const guild = (id: string): DirectoryGuild => ({ id, channels: [{ id: `${id}-channel` }] }) as unknown as DirectoryGuild;
const OPEN = guild('open'), HIDDEN = guild('hidden');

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
