// A saved-message card's archive preview: only its own target's message, only while saved messages are live. Privacy hides
// the old read at once; a change to the archived message replaces it when the new read lands.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setArchiveDirectory } from '@plugin-sdk/renderer/archiveScope';
import { changeSet, matchingChange, type ArchiveChangeSet, type ArchiveDeps } from '@plugin-sdk/renderer/archiveChangeSet';
import type { ArchiveChange, ArchiveMessage, DirectoryGuild } from '@shared/contract';
import type { SavedTarget } from '@shared/savedMessages';

// Uses Solid's browser runtime so resources load as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);
const { createRoot, createSignal } = createRequire(import.meta.url)('solid-js/dist/solid.cjs') as typeof import('solid-js');

/** Archive reads by message id, each answered by the test. */
const reads = new Map<string, ((m: ArchiveMessage | null) => void)[]>();
const listeners = new Map<string, () => void>();
/** Reports an archive change to the preview as the SDK does: narrowed to its kinds and scope. */
let archiveChanged: (change: Partial<ArchiveChange>) => void;
const [state, setState] = createSignal({ session: 'S1' as string | null, stale: false, revision: 1, pageEpoch: 1 });

vi.mock('@/api', () => ({ api: { core: { messageById: (id: string) => new Promise((answer) => reads.set(id, [...(reads.get(id) ?? []), answer])) } } }));
vi.mock('../src/renderer/src/state/events', () => ({
  onAppEvent: (type: string, fn: () => void) => { listeners.set(type, fn); return () => undefined; },
  onArchiveChange: (deps: ArchiveDeps, fn: (change: ArchiveChangeSet) => unknown) => {
    archiveChanged = (change) => {
      const matching = matchingChange({ changes: {}, insertOnlyChannelIds: [], ...change }, deps, () => 'G1');
      if (Object.keys(matching.changes).length) void fn(changeSet(matching));
    };
    return () => undefined;
  },
  onMessagePartsChanged: (fn: (ids: string[] | null) => void) => { listeners.set('parts', () => fn(null)); return () => undefined; },
}));
vi.mock('../src/renderer/src/state/savedMessages', () => ({ savedMessages: () => state() }));

// A renderer module: imported by path so the node type-check doesn't follow it.
const previewsPath = '../src/renderer/src/state/savedMessagePreviews';
const { createSavedMessagePreview } = (await import(previewsPath)) as { createSavedMessagePreview(target: () => SavedTarget): () => ArchiveMessage | null };

/** Each test's previews, disposed after it so they stop reading. */
const disposers: (() => void)[] = [];
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));
const CHANNEL = '100000000000000001';
const THREAD = '100000000000000002';
/** Discord's channel type of a public thread. */
const PUBLIC_THREAD = 11;
const message = (id: string, text: string, channelId = CHANNEL): ArchiveMessage => ({ id, channelId, content: text }) as ArchiveMessage;
const answer = (id: string, m: ArchiveMessage | null): void => reads.get(id)!.shift()!(m);
const target = (messageId: string): SavedTarget => ({ channelId: CHANNEL, messageId }) as SavedTarget;

function harness(first = 'M1') {
  const [row, setRow] = createSignal(target(first));
  const preview = createRoot((dispose) => { disposers.push(dispose); return createSavedMessagePreview(row); });
  return { preview, setRow };
}

describe("a saved message's preview", () => {
  afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));
  beforeEach(() => {
    reads.clear();
    listeners.clear();
    setState({ session: 'S1', stale: false, revision: 1, pageEpoch: 1 });
  });

  it("shows its target's archived message, never one from another channel", async () => {
    const h = harness();
    expect(h.preview()).toBeNull();
    answer('M1', message('M1', 'hello'));
    await settle();
    expect(h.preview()?.content).toBe('hello');
    h.setRow(target('M2'));
    expect(h.preview()).toBeNull();
    answer('M2', message('M2', 'elsewhere', '100000000000000009'));
    await settle();
    expect(h.preview()).toBeNull();
  });

  it("shows nothing of the previous target's while the next loads, nor its late answer", async () => {
    const h = harness();
    h.setRow(target('M2'));
    answer('M1', message('M1', 'old'));
    await settle();
    expect(h.preview()).toBeNull();
    answer('M2', message('M2', 'new'));
    await settle();
    expect(h.preview()?.content).toBe('new');
  });

  it('shows nothing without a live, current saved-message session', async () => {
    const h = harness();
    answer('M1', message('M1', 'hello'));
    await settle();
    setState((s) => ({ ...s, stale: true }));
    expect(h.preview()).toBeNull();
    setState((s) => ({ ...s, stale: false, session: null }));
    expect(h.preview()).toBeNull();
  });

  it('on a privacy change, hides the old read at once and shows the new one', async () => {
    const h = harness();
    answer('M1', message('M1', 'before'));
    await settle();
    listeners.get('privacy-changed')!();
    expect(h.preview()).toBeNull();
    answer('M1', message('M1', 'after'));
    await settle();
    expect(h.preview()?.content).toBe('after');
  });

  it.each<[string, () => void]>([
    ['its message changes', () => archiveChanged({ changes: { [CHANNEL]: ['edits'] }, messageIds: { [CHANNEL]: ['M1'] } })],
    ['the message it replies to changes', () => archiveChanged({ changes: { [CHANNEL]: ['deletes'] }, messageIds: { [CHANNEL]: ['REPLIED'] } })],
    ['unnamed rows of its channel change', () => archiveChanged({ changes: { [CHANNEL]: ['messages'] } })],
    ['member names change', () => archiveChanged({ changes: { '': ['names'], [CHANNEL]: ['messages'] }, messageIds: { [CHANNEL]: ['M9'] }, nameGuildIds: ['G1'] })],
    ['its message parts change', () => listeners.get('parts')!()],
  ])('when %s, keeps the old read until the new one lands', async (_name, change) => {
    const h = harness();
    answer('M1', { ...message('M1', 'before'), replyToId: 'REPLIED' });
    await settle();
    change();
    expect(h.preview()?.content).toBe('before');
    answer('M1', message('M1', 'after'));
    await settle();
    expect(h.preview()?.content).toBe('after');
  });

  it('reads again after a read the change came during, whose answer may predate it', async () => {
    const h = harness();
    archiveChanged({ changes: { [CHANNEL]: ['deletes'] }, messageIds: { [CHANNEL]: ['REPLIED'] } });
    answer('M1', { ...message('M1', 'before'), replyToId: 'REPLIED' });
    await settle();
    answer('M1', message('M1', 'after'));
    await settle();
    expect(h.preview()?.content).toBe('after');
  });

  it("reads nothing for other messages of its channel or the channel's threads", async () => {
    const h = harness();
    answer('M1', message('M1', 'hello'));
    await settle();
    archiveChanged({ changes: { [CHANNEL]: ['messages'] }, messageIds: { [CHANNEL]: ['M9'] }, insertOnlyChannelIds: [CHANNEL] });
    setArchiveDirectory([{ id: 'G1', channels: [{ id: THREAD, parentId: CHANNEL, kind: PUBLIC_THREAD }] }] as unknown as DirectoryGuild[]);
    archiveChanged({ changes: { [THREAD]: ['messages'] } });
    expect(h.preview()?.content).toBe('hello');
    expect(reads.get('M1')).toEqual([]);
  });

  it('reads again when the saved list changes', async () => {
    const h = harness();
    answer('M1', message('M1', 'before'));
    await settle();
    setState((s) => ({ ...s, revision: 2 }));
    expect(h.preview()).toBeNull();
    answer('M1', message('M1', 'after'));
    await settle();
    expect(h.preview()?.content).toBe('after');
  });
});
