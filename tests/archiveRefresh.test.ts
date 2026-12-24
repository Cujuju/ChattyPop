import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/phone';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent } from '@shared/contract';
import { ARCHIVE_REFRESH_MAX_WAIT_MS } from '@shared/archiveRefresh';
import { archiveChange } from './archiveChangeFixture';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
const source = vi.hoisted(() => ({ send: undefined as ((e: AppEvent) => void) | undefined }));
vi.mock('@/api', () => ({ api: { onEvent: (fn: (e: AppEvent) => void) => { source.send = fn; } } }));
const { createSignal } = await import('solid-js');
const path = '../src/plugin-sdk/renderer/archiveEvents';
const { onArchiveChange } = await import(path) as { onArchiveChange(deps: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveDeps, fn: (change: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveChangeSet, signal: AbortSignal) => unknown): () => void };
const eventPath = '../src/plugin-sdk/renderer/appEvents';
const { ARCHIVE_REFRESH_DEBOUNCE_MS } = await import(eventPath) as { ARCHIVE_REFRESH_DEBOUNCE_MS: number };
const disposers: (() => void)[] = [];
const send = (channel: string, kinds: Parameters<typeof archiveChange>[1] = ['messages'], inserts = false) => source.send!({ type: 'archive-changed', ...archiveChange(channel, kinds, inserts) });
const flush = () => vi.advanceTimersByTimeAsync(ARCHIVE_REFRESH_DEBOUNCE_MS);
beforeEach(() => vi.useFakeTimers());
afterEach(() => { disposers.splice(0).forEach((off) => off()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('SDK archive refresh gate over a fake event source', () => {
  it('matches a parent channel and its threads, excluding other parents', async () => {
    const path = '../src/plugin-sdk/renderer/archiveScope';
    const { setArchiveDirectory } = await import(path);
    setArchiveDirectory([{ id: 'g', channels: [{ id: 'parent' }, { id: 'thread', kind: 11, parentId: 'parent' }, { id: 'other', kind: 11, parentId: 'elsewhere' }, { id: 'category-child', kind: 0, parentId: 'parent' }] }]);
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['edits'], scope: () => ({ channelIds: ['parent'] }) }, read));
    send('other', ['edits']); send('category-child', ['edits']); await flush();
    expect(read).not.toHaveBeenCalled();
    send('thread', ['edits']); await flush();
    expect(read).toHaveBeenCalledOnce();
    expect([...read.mock.calls[0]![0].channelIds]).toEqual(['thread']);
  });

  it('reads nothing while hidden, then exactly once on show', async () => {
    const [shown, setShown] = createSignal(false);
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['attachments'], shown }, read));
    send('c', ['attachments']); send('c', ['attachments']);
    await flush();
    expect(read).not.toHaveBeenCalled();
    setShown(true);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated kinds and channels outside its reactive scope', async () => {
    const [channel, setChannel] = createSignal('a');
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['links'], scope: () => ({ channelIds: [channel()] }) }, read));
    send('a', ['reactions']); send('b', ['links']);
    await flush();
    expect(read).not.toHaveBeenCalled();
    setChannel('b'); send('b', ['links']);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst and retains the inserted range and mixed insert-only classification', async () => {
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['messages', 'edits'] }, read));
    source.send!({ type: 'archive-changed', ...archiveChange('a', ['messages'], true), inserted: { afterSeq: 2, throughSeq: 4 } });
    source.send!({ type: 'archive-changed', ...archiveChange('b', ['messages'], true), inserted: { afterSeq: 4, throughSeq: 6 } });
    send('b', ['edits']);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    const change = read.mock.calls[0]![0];
    expect(change.insertOnly('a')).toBe(true);
    expect(change.insertOnly('b')).toBe(false);
    expect(change.inserted).toEqual({ afterSeq: 2, throughSeq: 6 });
  });

  it('aborts a superseded flight and performs exactly one merged rerun after it settles', async () => {
    let finish!: () => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    disposers.push(onArchiveChange({ kinds: ['messages', 'edits'] }, read));
    send('a', ['messages'], true); await flush();
    const signal = read.mock.calls[0]![1] as AbortSignal;
    send('b', ['edits']); send('c', ['messages'], true); await flush();
    expect(signal.aborted).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    finish(); await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect([...read.mock.calls[1]![0].channelIds]).toEqual(['b', 'a', 'c']);
    await flush(); expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['closer together than the debounce', ARCHIVE_REFRESH_DEBOUNCE_MS / 4, 0],
    ['further apart than the debounce', ARCHIVE_REFRESH_DEBOUNCE_MS * 1.1, ARCHIVE_REFRESH_DEBOUNCE_MS / 2],
    ['closer together than a read takes', ARCHIVE_REFRESH_DEBOUNCE_MS * 1.1, ARCHIVE_REFRESH_DEBOUNCE_MS * 1.5],
  ])('keeps refreshing while changes never pause: %s', async (_name, everyMs, readMs) => {
    const finished: number[] = [];
    const read = vi.fn(async (_change: unknown, signal: AbortSignal) => {
      await new Promise((done) => setTimeout(done, readMs));
      if (!signal.aborted) finished.push(Date.now());
    });
    disposers.push(onArchiveChange({ kinds: ['attachments'] }, read));
    const start = Date.now();
    const minutes = 2 * 60_000;
    while (Date.now() - start < minutes) { send('a', ['attachments']); await vi.advanceTimersByTimeAsync(everyMs); }
    const waits = [...finished, start + minutes].map((at, i) => at - (finished[i - 1] ?? start));
    // An interrupted read may have to end first, then the one that finishes runs.
    expect(Math.max(...waits)).toBeLessThanOrEqual(ARCHIVE_REFRESH_MAX_WAIT_MS + ARCHIVE_REFRESH_DEBOUNCE_MS + 2 * readMs);
    // Still coalesced: far fewer reads than changes.
    expect(finished.length).toBeLessThan(minutes / ARCHIVE_REFRESH_DEBOUNCE_MS / 2);
  });

  it('disposal aborts in-flight work and drops a queued refresh', async () => {
    let finish!: () => void;
    const read = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const off = onArchiveChange({ kinds: ['messages'] }, read);
    send('a'); await flush();
    send('b'); off();
    expect((read.mock.calls[0] as unknown as [unknown, AbortSignal])[1].aborted).toBe(true);
    finish(); await flush(); send('a'); await flush();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('resolves guild scopes from the shared directory and filters unrelated plugin writes', async () => {
    const scopePath = '../src/plugin-sdk/renderer/archiveScope';
    const { setArchiveDirectory } = await import(scopePath);
    setArchiveDirectory([{ id: 'g', channels: [{ id: 'c' }] }, { id: 'other', channels: [{ id: 'outside' }] }]);
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['links', 'plugin'], scope: () => ({ guildIds: ['g'] }), pluginIds: ['plans'] }, read));
    send('outside', ['links']);
    source.send!({ type: 'archive-changed', ...archiveChange('c', ['plugin']), pluginIds: ['unrelated'] });
    await flush(); expect(read).not.toHaveBeenCalled();
    send('c', ['links']); await flush(); expect(read).toHaveBeenCalledTimes(1);
  });

  it('flushes live changes on the leading edge without starvation while coalescing rapid floods', async () => {
    const read = vi.fn();
    disposers.push(onArchiveChange({ kinds: ['messages'], scope: () => ({ channelIds: ['c'] }), liveDelayMs: 50, delayMs: 500 }, read));
    const liveSend = () => source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    // First live message flushes immediately (0ms).
    liveSend();
    expect(read).toHaveBeenCalledTimes(1);
    // Rapid flood within cooldown coalesces into one trailing flush without resetting past 50ms.
    await vi.advanceTimersByTimeAsync(10);
    liveSend();
    await vi.advanceTimersByTimeAsync(10);
    liveSend();
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30);
    expect(read).toHaveBeenCalledTimes(2);
    // Subsequent conversational message after cooldown flushes immediately again.
    await vi.advanceTimersByTimeAsync(60);
    liveSend();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not abort an in-flight read on live updates and runs one merged follow-up after completion', async () => {
    let finish!: () => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    disposers.push(onArchiveChange({ kinds: ['messages'], scope: () => ({ channelIds: ['c'] }), liveDelayMs: 50 }, read));
    const liveSend = () => source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    liveSend();
    expect(read).toHaveBeenCalledTimes(1);
    const signal = read.mock.calls[0]![1] as AbortSignal;
    liveSend();
    expect(signal.aborted).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(50);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each(['before rejection', 'after rejection', 'after navigation'])('recovers a missed live read on reconnect %s', async (timing) => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const reconnect = () => target.dispatchEvent(new Event(DESKTOP_CONNECTED_EVENT));
    const [channel, select] = createSignal('c');
    const read = vi.fn().mockRejectedValueOnce(new DesktopUnreachableError());
    disposers.push(onArchiveChange({ kinds: ['messages'], scope: () => ({ channelIds: [channel()] }), liveDelayMs: 50 }, read));
    reconnect();
    expect(read).not.toHaveBeenCalled();
    source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    if (timing === 'before rejection') reconnect();
    else {
      await flush();
      expect(read).toHaveBeenCalledOnce();
      if (timing === 'after navigation') select('other');
      reconnect();
    }
    await flush();
    reconnect();
    await flush();
    expect(read).toHaveBeenCalledTimes(timing === 'after navigation' ? 1 : 2);
  });

  it('keeps the live read active when backfill arrives and reads backfill once later', async () => {
    let finish!: () => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    disposers.push(onArchiveChange({ kinds: ['messages'], liveDelayMs: 50 }, read));
    source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    send('other');
    expect(read.mock.calls[0]![1].aborted).toBe(false);
    finish();
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect([...read.mock.calls[1]![0].channelIds]).toEqual(['other']);
  });

  it('lets a live arrival supersede a bulk timer armed while a read is in flight', async () => {
    let finish!: () => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    disposers.push(onArchiveChange({ kinds: ['messages'], liveDelayMs: 50 }, read));
    const liveSend = () => source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    liveSend();
    expect(read).toHaveBeenCalledTimes(1);
    // Backfill arrives during flight (arms 2000ms bulk timer), then a live arrival arrives before flight settles.
    send('c', ['messages'], true);
    liveSend();
    finish();
    await vi.advanceTimersByTimeAsync(50);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('prevents backfill arriving after a pending live update during flight from arming a bulk timer', async () => {
    let finish!: () => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    disposers.push(onArchiveChange({ kinds: ['messages'], liveDelayMs: 50 }, read));
    const liveSend = () => source.send!({ type: 'archive-changed', ...archiveChange('c', ['messages'], true), liveChannelIds: ['c'] });
    liveSend();
    expect(read).toHaveBeenCalledTimes(1);
    // Live arrives during flight, THEN backfill arrives before flight settles.
    liveSend();
    send('c', ['messages'], true);
    finish();
    await vi.advanceTimersByTimeAsync(50);
    expect(read).toHaveBeenCalledTimes(2);
  });

});
