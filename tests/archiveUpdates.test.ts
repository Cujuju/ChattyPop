// The Archive's loaded rows follow archive changes wherever the window sits, and stay one unbroken stretch of the channel.
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent, ArchiveMessage, MessagePageQuery, MessageWindow } from '@shared/contract';
import { postedArchiveMessage } from '@shared/postedMessage';
import { acceptedMessage } from './postedMessageFixture';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
/** The channel's archived rows, oldest first, as core reads them. */
const env = vi.hoisted(() => ({ rows: [] as ArchiveMessage[], listeners: new Map<string, (e: AppEvent) => Promise<void>>(), reread: [] as string[], windowGate: undefined as Promise<void> | undefined, setPageShown: (_shown: boolean): void => undefined }));

function page(q: MessagePageQuery): ArchiveMessage[] {
  const rows = env.rows;
  const at = (id: string): number => rows.findIndex((m) => m.id === id);
  if (q.around) {
    const i = at(q.around);
    const half = Math.ceil(q.limit / 2);
    return rows.slice(Math.max(0, i - half + 1), i + 1 + q.limit - half);
  }
  if (q.before) return rows.slice(0, at(q.before)).slice(-q.limit);
  if (q.after) return rows.slice(at(q.after) + 1, at(q.after) + 1 + q.limit);
  return rows.slice(-q.limit);
}
vi.mock('@/api', () => ({
  api: {
    core: {
      messagePage: async (q: MessagePageQuery) => page(q),
      messageWindow: async (q: MessagePageQuery): Promise<MessageWindow> => {
        const items = page(q);
        const reachesNewest = items.at(-1)?.id === env.rows.at(-1)?.id;
        if (env.windowGate) await env.windowGate;
        return { items, reachesNewest };
      },
      messagesByIds: async (ids: string[]) => (env.reread.push(...ids), env.rows.filter((m) => ids.includes(m.id))),
    },
    discord: { shownChannel: async () => null },
  },
}));
vi.mock('../src/renderer/src/state/events', async () => { const { archiveListener } = await import('./archiveChangeFixture'); return ({
  onArchiveChange: (deps: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveDeps, fn: (c: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveChangeSet, signal: AbortSignal) => unknown) => env.listeners.set('archive-changed', archiveListener(deps, fn) as never),
  onAppEvent: (type: string, handler: (e: AppEvent) => Promise<void>) => env.listeners.set(type, handler),
  onMessagePartsChanged: () => {},
}); });
vi.mock('../src/renderer/src/state/ui', () => ({ inCompanion: true, inPanelWindow: false }));
vi.mock('../src/renderer/src/state/directory', () => ({ channelById: () => ({}), refetchDirectory: async () => {} }));
vi.mock('../src/renderer/src/state/chat', () => ({ chatSource: () => 'archive', setChatSource: () => {} }));
vi.mock('@plugin-sdk/renderer/settings', async () => {
  const { createSignal } = await import('solid-js');
  return { createSetting: (_key: string, initial: unknown) => [...createSignal(initial), { loaded: Promise.resolve() }] };
});

vi.mock('@plugin-sdk/renderer/panelShown', async (importOriginal) => {
  const { createSignal } = await import('solid-js');
  const [pageShown, setPageShown] = createSignal(true);
  env.setPageShown = (shown) => void setPageShown(shown);
  return { ...(await importOriginal<Record<string, unknown>>()), pageShown };
});

// A variable path keeps the renderer module (its `@/` imports) out of the node type-check.
const ARCHIVE = '../src/renderer/src/state/archive';
const archive = (await import(ARCHIVE)) as {
  archiveState: { items: ArchiveMessage[] };
  openArchive(channelId: string, messageId?: string): Promise<void>;
  loadOlder(): Promise<number>;
  loadNewer(): Promise<void>;
  atNewest(): boolean;
  archiveLoads(): number;
};
const CHANNEL = '200000000000000001';
/** Messages per Archive page, as archive.ts reads them. */
const PAGE = 100;
/** archive.ts's catch-up budget: pages one change reads at most. */
const CATCH_UP_PAGES = 100;
const base = postedArchiveMessage(acceptedMessage({ channelId: CHANNEL, text: '', nonce: '0', files: [], replyTo: null, stickerId: null, gif: null }).message, '0');
/** Message `n` of the channel: ids and times rise with n. */
const row = (n: number): ArchiveMessage => ({ ...base, id: String(n), ts: n, content: `m${n}` });
const rows = (from: number, to: number): ArchiveMessage[] => Array.from({ length: to - from + 1 }, (_, i) => row(from + i));
const shown = (): number[] => archive.archiveState.items.map((m) => Number(m.id));
const change = (insertOnly = false): Promise<void> =>
  env.listeners.get('archive-changed')!({ type: 'archive-changed', changes: { [CHANNEL]: [insertOnly ? 'messages' : 'edits'] }, insertOnlyChannelIds: insertOnly ? [CHANNEL] : [] });
/** Edits message `n` in the archive and marks it deleted. */
const editAndDelete = (n: number): void => {
  env.rows = env.rows.map((m) => (m.id === String(n) ? { ...m, content: 'edited on Discord', deletedAt: 42 } : m));
};
const shownRow = (n: number): ArchiveMessage | undefined => archive.archiveState.items.find((m) => m.id === String(n));
/** Every shown row follows the one before it in the channel, with none between them. */
const unbroken = (): boolean => shown().every((n, i, all) => i === 0 || n === all[i - 1]! + 1);

beforeEach(() => {
  env.rows = [];
  env.reread = [];
});

describe('loaded rows follow archive changes', () => {
  it('in a window opened around an older message', async () => {
    env.rows = rows(1, 1000);
    await archive.openArchive(CHANNEL, '10');
    expect(archive.atNewest()).toBe(false);
    editAndDelete(10);
    await change();
    expect(shownRow(10)).toMatchObject({ content: 'edited on Discord', deletedAt: 42 });
  });

  it('on an older loaded page of a window at the newest', async () => {
    env.rows = rows(1, 2 * PAGE);
    await archive.openArchive(CHANNEL);
    expect(await archive.loadOlder()).toBe(PAGE);
    editAndDelete(1);
    await change();
    expect(shownRow(1)).toMatchObject({ content: 'edited on Discord', deletedAt: 42 });
    expect(shown()).toEqual(rows(1, 2 * PAGE).map((m) => Number(m.id)));
  });

  it('not for an insert-only change, which only appends', async () => {
    env.rows = rows(1, 2 * PAGE);
    await archive.openArchive(CHANNEL);
    editAndDelete(PAGE + 1);
    env.rows = [...env.rows, row(2 * PAGE + 1)];
    await change(true);
    expect(shown().at(-1)).toBe(2 * PAGE + 1);
    expect(shownRow(PAGE + 1)?.content).toBe(`m${PAGE + 1}`);
  });
});

describe('a change naming its rows', () => {
  /** Pages loaded above the newest: many more rows than the change names. */
  const LOADED_PAGES = 10;

  it('re-reads only those rows and the loaded replies to them, however many rows are loaded', async () => {
    const reply = { ...row(PAGE + 1), replyToId: '1' };
    env.rows = [...rows(1, PAGE), reply, ...rows(PAGE + 2, LOADED_PAGES * PAGE)];
    await archive.openArchive(CHANNEL);
    for (let page = 1; page < LOADED_PAGES; page++) await archive.loadOlder();
    expect(shown()).toHaveLength(LOADED_PAGES * PAGE);
    editAndDelete(1);
    await env.listeners.get('archive-changed')!({
      type: 'archive-changed', changes: { [CHANNEL]: ['edits'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['1'] },
    });
    expect(shownRow(1)).toMatchObject({ content: 'edited on Discord', deletedAt: 42 });
    expect(env.reread.sort()).toEqual(['1', String(PAGE + 1)]);
  });
});

describe('a catch-up past its budget', () => {
  const beyond = CATCH_UP_PAGES * PAGE + 2 * PAGE + 1;

  it.each([false, true])('leaves no gap, and pages on to the newest (insert-only: %s)', async (insertOnly) => {
    env.rows = rows(1, 1);
    await archive.openArchive(CHANNEL);
    env.rows = rows(1, beyond);
    await change(insertOnly);
    expect(unbroken()).toBe(true);
    expect(archive.atNewest()).toBe(false);
    for (let guard = 0; !archive.atNewest() && guard < beyond / PAGE; guard++) await archive.loadNewer();
    expect(archive.atNewest()).toBe(true);
    expect(unbroken()).toBe(true);
    expect(shown().at(-1)).toBe(beyond);
  });
});

describe('hiding the page while the Archive reads', () => {
  const NEWEST = 10 * PAGE;
  /** Hides the page before `read` is answered, then shows it again once everything has settled. */
  const hideDuring = async (read: () => Promise<unknown>): Promise<void> => {
    const reading = read();
    env.setPageShown(false);
    await reading;
    env.setPageShown(true);
    await new Promise((resolve) => setTimeout(resolve));
  };

  it('waits for the repeated window before catching up on an arrival', async () => {
    env.rows = rows(1, NEWEST);
    await archive.openArchive(CHANNEL, '100');
    expect(archive.atNewest()).toBe(false);
    const gate = Promise.withResolvers<void>();
    const opening = archive.openArchive(CHANNEL);
    env.setPageShown(false);
    await opening;
    env.windowGate = gate.promise;
    env.setPageShown(true);
    await Promise.resolve();
    env.rows.push(row(NEWEST + 1));
    const arrival = change(true);
    await new Promise((resolve) => setImmediate(resolve));
    env.windowGate = undefined;
    gate.resolve();
    await arrival;
    await new Promise((resolve) => setImmediate(resolve));
    expect(shown().at(-1)).toBe(NEWEST + 1);
    expect(archive.atNewest()).toBe(true);
  });

  it('keeps the pages scrolled through when an older one is cut short', async () => {
    env.rows = rows(1, NEWEST);
    await archive.openArchive(CHANNEL);
    await archive.loadOlder();
    const before = shown();
    expect(before).toHaveLength(2 * PAGE);
    await hideDuring(archive.loadOlder);
    expect(shown()).toEqual(before);
    expect(await archive.loadOlder()).toBe(PAGE);
    expect(unbroken()).toBe(true);
  });

  it('finishes an open it cut short: the rows, whether they reach the newest, and the view told to place itself', async () => {
    env.rows = rows(1, NEWEST);
    await archive.openArchive(CHANNEL);
    const loads = archive.archiveLoads();
    await hideDuring(() => archive.openArchive(CHANNEL, '100'));
    expect(shown()).toContain(100);
    expect(shown()).not.toContain(NEWEST);
    expect(archive.atNewest()).toBe(false);
    expect(archive.archiveLoads()).toBe(loads + 1);
    await archive.loadNewer();
    expect(shown()).toHaveLength(2 * PAGE);
    expect(unbroken()).toBe(true);
  });
});
