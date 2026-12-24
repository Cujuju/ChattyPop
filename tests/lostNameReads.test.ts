// A name on screen whose read is lost is asked for again: by then no view asks by itself, as its name never changed.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PersonName } from '@shared/contract';
import { DESKTOP_CONNECTED_EVENT } from '@shared/desktopConnection';

// Uses Solid's browser runtime, its store's too, so names on screen follow the store as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => {
  const require = createRequire(import.meta.url);
  const browser = require.resolve('solid-js/dist/solid.cjs');
  require(browser);
  // The store requires 'solid-js', which Node resolves to the server build: its reads would not be tracked.
  require.cache[require.resolve('solid-js')] = require.cache[browser];
  return require('solid-js/store/dist/store.cjs') as Record<string, unknown>;
});
const { createEffect, createRoot } = createRequire(import.meta.url)('solid-js/dist/solid.cjs') as typeof import('solid-js');

interface Read { ids: string[]; channelId: string | null; answer(): void; lose(error?: Error): void }
const env = vi.hoisted(() => ({ reads: [] as Read[], events: new Map<string, () => void>(), unreachable: (): Error => new Error() }));
vi.mock('@/api', () => ({ api: { core: { personNames: (ids: string[], channelId: string | null) => new Promise((resolve, reject) => env.reads.push({
  ids, channelId,
  answer: () => resolve(ids.map((id) => ({ id, name: `Name of ${id}` }) as PersonName)),
  lose: (error = env.unreachable()) => reject(error),
})) } } }));
vi.mock('../src/renderer/src/state/events', () => ({
  onAppEvent: (type: string, fn: () => void) => env.events.set(type, fn),
  onArchiveChange: (_deps: unknown, fn: () => void) => env.events.set('names', fn),
}));

// A renderer module: imported by path so the node type-check doesn't follow it.
const statePath = '../src/renderer/src/state/personNames';
const CHANNEL = '200000000000000001';
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
let page: EventTarget;
let reported: ReturnType<typeof vi.fn>;
const reconnect = (): void => void page.dispatchEvent(new Event(DESKTOP_CONNECTED_EVENT));
const nextRead = (): Read => env.reads.shift()!;
/** The names two views show, as last drawn. */
let shown: Record<string, string | undefined>;
let dispose: () => void;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('window', page = new EventTarget());
  vi.stubGlobal('reportError', reported = vi.fn());
  env.reads.length = 0;
  // The class the freshly loaded module checks against.
  const { DesktopUnreachableError } = await import('@shared/desktopConnection');
  env.unreachable = () => new DesktopUnreachableError();
  const { personName } = (await import(statePath)) as { personName(userId: string, channelId: string | null): PersonName | null | undefined };
  shown = {};
  dispose = createRoot((end) => {
    createEffect(() => { shown.U1 = personName('U1', CHANNEL)?.name; });
    createEffect(() => { shown.U2 = personName('U2', null)?.name; });
    return end;
  });
  await settle();
  expect(env.reads.map((r) => [r.ids, r.channelId])).toEqual([[['U1'], CHANNEL], [['U2'], null]]);
});
afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
});

const answerAll = async (): Promise<void> => {
  while (env.reads.length) {
    nextRead().answer();
    await settle();
  }
};

it.each<[string, () => void]>([
  ['the desktop is reachable again', reconnect],
  ['names change', () => env.events.get('names')!()],
  ['privacy mode changes', () => env.events.get('privacy-changed')!()],
])('asks for lost names again when %s', async (_when, happens) => {
  nextRead().lose();
  nextRead().lose();
  await settle();
  expect(env.reads).toEqual([]);
  expect(shown).toEqual({ U1: undefined, U2: undefined });
  happens();
  await settle();
  expect(env.reads.map((r) => [r.ids, r.channelId])).toEqual([[['U1'], CHANNEL], [['U2'], null]]);
  await answerAll();
  expect(shown).toEqual({ U1: 'Name of U1', U2: 'Name of U2' });
  reconnect();
  await settle();
  expect(env.reads).toEqual([]);
});

it('asks again at once for a read lost after the desktop was already back', async () => {
  reconnect();
  nextRead().lose();
  await settle();
  await answerAll();
  expect(shown).toEqual({ U1: 'Name of U1', U2: 'Name of U2' });
});

it('reads again the names whose answer a privacy change made void', async () => {
  const before = [nextRead(), nextRead()];
  env.events.get('privacy-changed')!();
  before.forEach((read) => read.answer());
  await settle();
  expect(shown).toEqual({ U1: undefined, U2: undefined });
  await answerAll();
  expect(shown).toEqual({ U1: 'Name of U1', U2: 'Name of U2' });
});

it('clears names on screen the moment privacy mode changes', async () => {
  await answerAll();
  expect(shown).toEqual({ U1: 'Name of U1', U2: 'Name of U2' });
  env.events.get('privacy-changed')!();
  expect(shown).toEqual({ U1: undefined, U2: undefined });
  await settle();
  await answerAll();
  expect(shown).toEqual({ U1: 'Name of U1', U2: 'Name of U2' });
});

it('asks again at once for a read lost after privacy mode changed', async () => {
  const before = [nextRead(), nextRead()];
  env.events.get('privacy-changed')!();
  await settle();
  await answerAll();
  before.forEach((read) => read.lose());
  await settle();
  expect(env.reads.map((r) => r.ids)).toEqual([['U1'], ['U2']]);
});

it('reports a read core failed, but not one lost with the connection', async () => {
  const failure = new Error('database is locked');
  nextRead().lose();
  nextRead().lose(failure);
  await settle();
  expect(reported.mock.calls).toEqual([[failure]]);
});
