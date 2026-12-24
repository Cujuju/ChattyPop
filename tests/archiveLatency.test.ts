import { createRequire } from 'node:module';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent, ArchiveMessage, MessageWindow } from '@shared/contract';
import { ArchiveChanges, NAMED_ROWS_MAX, changedMessages, wholeChannel } from '@shared/archiveChanges';
import { postedArchiveMessage } from '@shared/postedMessage';
import { acceptedMessage } from './postedMessageFixture';
import { sentRows } from '../src/renderer/src/state/outboxSent';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
const env = vi.hoisted(() => ({ page: vi.fn(), window: vi.fn(), listeners: new Map<string, (e: AppEvent) => Promise<void>>() }));
vi.mock('@/api', () => ({ api: { core: { messagePage: env.page, messageWindow: env.window }, discord: { shownChannel: async () => null } } }));
vi.mock('../src/renderer/src/state/events', async () => { const { archiveListener } = await import('./archiveChangeFixture'); return ({
  onArchiveChange: (deps: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveDeps, fn: (c: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveChangeSet, signal: AbortSignal) => unknown) => env.listeners.set('archive-changed', archiveListener(deps, fn) as never),
  onAppEvent: (type: string, handler: (e: AppEvent) => Promise<void>) => env.listeners.set(type, handler),
  onMessagePartsChanged: () => {},
}); });
vi.mock('../src/renderer/src/state/ui', () => ({ inCompanion: true, inPanelWindow: false }));
vi.mock('../src/renderer/src/state/directory', () => ({ channelById: () => ({}), directoryAfterPrivacy: () => null, refetchDirectory: async () => {} }));
vi.mock('../src/renderer/src/state/chat', () => ({ chatSource: () => 'archive', setChatSource: () => {} }));
vi.mock('@plugin-sdk/renderer/settings', async () => {
  const { createSignal } = await import('solid-js');
  return { createSetting: (_key: string, initial: unknown) => [...createSignal(initial), { loaded: Promise.resolve() }] };
});

const desktop = new EventTarget();
vi.stubGlobal('window', desktop);
afterAll(() => vi.unstubAllGlobals());
const archivePath = '../src/renderer/src/state/archive';
const { archiveState, loadOlder, openArchive, openArchiveAt, atNewest, preparePhoneArchive, openRestoredArchive, archiveChannelId } = await import(archivePath);
const CHANNEL = '200000000000000001';
const FIRST = '1420000000000000000';
const SECOND = '1420000000000000001';
const row = (id: string): ArchiveMessage => ({
  ...postedArchiveMessage(acceptedMessage({ channelId: CHANNEL, text: id, nonce: id, files: [], replyTo: null, stickerId: null, gif: null }).message, id), id,
});
const event = (insertOnly: boolean): AppEvent => ({ type: 'archive-changed', changes: { [CHANNEL]: [insertOnly ? 'messages' : 'edits'] }, insertOnlyChannelIds: insertOnly ? [CHANNEL] : [] });
const change = (insertOnly: boolean) => env.listeners.get('archive-changed')!(event(insertOnly));

beforeEach(async () => {
  env.page.mockReset();
  env.window.mockReset().mockResolvedValue({ items: [row(FIRST)], reachesNewest: true } satisfies MessageWindow);
  await openArchive(CHANNEL);
  env.page.mockClear();
  env.window.mockClear();
});

describe('phone directory startup', () => {
  const path = '../src/renderer/src/state/phoneDirectory';
  const channel = { id: CHANNEL, optedIn: true };

  it('keeps the selected channel separate until the first frame and retires it on full publication', async () => {
    const { phoneDirectoryStart } = await import(path);
    const start = phoneDirectoryStart(true);
    const wait = start.wait();
    expect(start.beginWindow()).toBe(true);
    start.pageMounted();
    start.finishWindow(channel);
    expect(start.wait()).toBe(wait);
    expect(start.channel(CHANNEL)).toBe(channel);
    expect(start.channel('other')).toBeUndefined();
    start.release();
    await wait;
    expect(start.beginWindow()).toBe(false);
    expect(start.channel(CHANNEL)).toBe(channel);
    start.clear();
    expect(start.channel(CHANNEL)).toBeUndefined();
  });

  it('releases on other tabs, unavailable metadata, opt-out and early drawer open', async () => {
    const { phoneDirectoryStart } = await import(path);
    expect(phoneDirectoryStart(false).wait()).toBeUndefined();
    const other = phoneDirectoryStart(true);
    other.pageMounted();
    expect(other.wait()).toBeUndefined();
    for (const result of [undefined, { ...channel, optedIn: false }, channel]) {
      const start = phoneDirectoryStart(true);
      start.beginWindow();
      start.pageMounted();
      if (result === channel) start.release();
      start.finishWindow(result);
      expect(start.wait()).toBeUndefined();
      expect(start.channel(CHANNEL)).toBeUndefined();
    }
  });
});

describe('archive arrival and restore latency', () => {
  it('keeps the phone selection but waits for the Archive view before reading its remembered place', async () => {
    const remembered = '200000000000000002';
    env.window.mockResolvedValueOnce({ items: [{ ...row(FIRST), channelId: remembered }], reachesNewest: true });
    const restored = preparePhoneArchive(() => openArchiveAt({ channelId: remembered, messageId: FIRST, bottom: 0 }));
    expect(archiveChannelId()).toBe(remembered);
    expect(env.window).not.toHaveBeenCalled();
    openRestoredArchive([], 1);
    openRestoredArchive([], 1);
    await restored;
    expect(env.window.mock.calls).toEqual([[{ channelId: remembered, around: FIRST, limit: 100 }]]);
    expect(archiveState.items[0]?.channelId).toBe(remembered);
  });

  it('pages from a full phone viewport with the normal cursor and page size', async () => {
    env.window.mockResolvedValueOnce({ items: [row(SECOND)], reachesNewest: true });
    const restored = preparePhoneArchive(() => openArchive(CHANNEL));
    openRestoredArchive([], 1);
    await restored;
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 1 }]]);
    expect(archiveState.reachedStart).toBe(false);
    expect(archiveState.viewportWindow).toBe(true);
    env.page.mockResolvedValueOnce([row(FIRST)]);
    await loadOlder();
    expect(env.page.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100, before: SECOND }]]);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
    expect(archiveState.reachedStart).toBe(true);
    await openArchive(CHANNEL);
    expect(env.window).toHaveBeenLastCalledWith({ channelId: CHANNEL, limit: 100 });
    expect(archiveState.viewportWindow).toBe(false);
  });

  it('caps a tall phone viewport and stops at a short page', async () => {
    const restored = preparePhoneArchive(() => openArchive(CHANNEL));
    openRestoredArchive([], 101);
    await restored;
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100 }]]);
    expect(archiveState.reachedStart).toBe(true);
  });

  it('keeps the replacement for an opted-out channel deferred until the view opens', async () => {
    const obsolete = preparePhoneArchive(() => openArchive('200000000000000002'));
    const replacement = openArchive(CHANNEL);
    await obsolete;
    expect(archiveChannelId()).toBe(CHANNEL);
    expect(env.window).not.toHaveBeenCalled();
    openRestoredArchive([{ id: CHANNEL }]);
    await replacement;
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100 }]]);
  });

  it('a privacy refresh cannot supersede a first visit begun while the directory reloads', async () => {
    const restored = preparePhoneArchive(() => openArchiveAt({ channelId: CHANNEL, messageId: FIRST, bottom: 0 }));
    const privacy = env.listeners.get('privacy-changed')!({ type: 'privacy-changed' });
    openRestoredArchive([{ id: CHANNEL }]);
    await Promise.all([privacy, restored]);
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, around: FIRST, limit: 100 }]]);
  });

  it('a notification jump supersedes a hidden restore without waiting for the view', async () => {
    const restored = preparePhoneArchive(() => {
      const waiting = openArchive(CHANNEL);
      return Promise.all([waiting, openArchive(CHANNEL, SECOND)]);
    });
    await restored;
    openRestoredArchive([]);
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, around: SECOND, limit: 100 }]]);
  });

  it.each([true, false])('drops stale rows and retries only a still-selected channel (navigate away %s)', async (leave) => {
    const next = '200000000000000002';
    env.window.mockRejectedValueOnce(new DesktopUnreachableError());
    await openArchive(next);
    expect(archiveState.items).toHaveLength(0);
    if (leave) await openArchive(CHANNEL);
    else env.window.mockResolvedValueOnce({ items: [{ ...row(SECOND), channelId: next }], reachesNewest: true });
    desktop.dispatchEvent(new Event(DESKTOP_CONNECTED_EVENT));
    await vi.waitFor(() => expect(archiveState.items[0]?.channelId).toBe(leave ? CHANNEL : next));
    expect(env.window).toHaveBeenCalledTimes(2);
  });

  it('reads only catch-up for inserts, while preserving the raw database cursor', async () => {
    env.page.mockResolvedValue([row(SECOND)]);
    await change(true);
    expect(env.page.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100, after: FIRST }]]);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
  });

  it.each(['edit', 'delete'])('refreshes existing rows for an %s after catch-up', async (kind) => {
    env.page.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...row(FIRST), content: 'updated', deletedAt: kind === 'delete' ? Date.now() : null }]);
    await change(false);
    expect(env.page.mock.calls).toEqual([
      [{ channelId: CHANNEL, limit: 100, after: FIRST }], [{ channelId: CHANNEL, limit: 100 }],
    ]);
    expect(archiveState.items[0]?.content).toBe('updated');
    expect(archiveState.items[0]?.deletedAt !== null).toBe(kind === 'delete');
  });

  it('reads the newest page for a previously empty channel', async () => {
    env.window.mockResolvedValue({ items: [], reachesNewest: true });
    await openArchive(CHANNEL);
    env.page.mockResolvedValue([row(FIRST)]);
    await change(true);
    expect(env.page.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100 }]]);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST]);
  });

  it('serializes overlapping arrival reads so later inserts cannot fall behind an older snapshot', async () => {
    let resolve!: (page: ArchiveMessage[]) => void;
    env.page.mockReturnValueOnce(new Promise<ArchiveMessage[]>((r) => { resolve = r; })).mockResolvedValueOnce([row(SECOND)]);
    const first = change(true);
    await vi.waitFor(() => expect(env.page).toHaveBeenCalledTimes(1));
    const later = change(true);
    expect(env.page).toHaveBeenCalledTimes(1);
    resolve([]);
    await Promise.all([first, later]);
    expect(env.page).toHaveBeenCalledTimes(2);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
  });

  it('does not use an accepted but unarchived row as its catch-up cursor', async () => {
    const accepted = acceptedMessage({ channelId: CHANNEL, text: 'sent', nonce: SECOND, files: [], replyTo: null, stickerId: null, gif: null });
    sentRows.accept({ ...accepted, message: { ...accepted.message, id: SECOND } });
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
    env.page.mockResolvedValue([row(SECOND)]);
    await change(true);
    expect(env.page.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100, after: FIRST }]]);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
  });

  it('waits for an in-flight restore before reading an insert arriving during it', async () => {
    let resolve!: (page: MessageWindow) => void;
    env.window.mockReturnValueOnce(new Promise<MessageWindow>((r) => { resolve = r; }));
    const opening = openArchive(CHANNEL);
    env.page.mockResolvedValue([row(SECOND)]);
    const arrival = change(true);
    await Promise.resolve();
    expect(env.page).not.toHaveBeenCalled();
    resolve({ items: [row(FIRST)], reachesNewest: true });
    await Promise.all([opening, arrival]);
    expect(env.page).toHaveBeenCalledTimes(1);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST, SECOND]);
  });

  it('restores the page and reachesNewest through one RPC', async () => {
    env.window.mockResolvedValue({ items: [row(FIRST)], reachesNewest: false });
    await openArchiveAt({ channelId: CHANNEL, messageId: FIRST, bottom: 0 });
    expect(env.window.mock.calls).toEqual([[{ channelId: CHANNEL, limit: 100, around: FIRST }]]);
    expect(env.page).not.toHaveBeenCalled();
    expect(atNewest()).toBe(false);
    expect(archiveState.items.map((m: ArchiveMessage) => m.id)).toEqual([FIRST]);
  });
});

describe('archive change batches', () => {
  it('marks only proved insert-only channels, regardless of write order', () => {
    const batch = new ArchiveChanges();
    batch.add(wholeChannel('insert'), ['messages'], { insertOnly: true });
    batch.add(wholeChannel('edited'), ['edits']);
    batch.add(wholeChannel('edited'), ['messages'], { insertOnly: true });
    batch.add(wholeChannel('deleted'), ['messages'], { insertOnly: true });
    batch.add(wholeChannel('deleted'), ['deletes']);
    expect(batch.take()).toEqual({ changes: { insert: ['messages'], edited: ['edits', 'messages'], deleted: ['messages', 'deletes'] }, insertOnlyChannelIds: ['insert'] });
    expect(batch.take()).toEqual({ changes: {}, insertOnlyChannelIds: [] });
  });

  it('name the rows of a channel only while every change to it names them, within the bound', () => {
    const batch = new ArchiveChanges();
    batch.add(changedMessages('named', ['1']), ['edits']);
    batch.add(changedMessages('named', ['2']), ['reactions']);
    batch.add(changedMessages('mixed', ['3']), ['edits']);
    batch.add(wholeChannel('mixed'), ['plugin']);
    batch.add(changedMessages('many', Array.from({ length: NAMED_ROWS_MAX + 1 }, (_, i) => String(i))), ['deletes']);
    expect(batch.take().messageIds).toEqual({ named: ['1', '2'] });
    const merged = new ArchiveChanges();
    merged.merge({ changes: { named: ['edits'] }, insertOnlyChannelIds: [], messageIds: { named: ['1'] } });
    merged.merge({ changes: { named: ['edits'], other: ['edits'] }, insertOnlyChannelIds: [], messageIds: { named: ['2'] } });
    expect(merged.take().messageIds).toEqual({ named: ['1', '2'] });
  });
});
