// An unread-banner action opens one frozen, stable instance that ends on close, channel, identity, privacy or item loss.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Item = { id: string; label: string; Component: () => null };
type Props = { channelId: string; firstId: string; firstTs: number; untilTs: number; count: number; onClose(): void };
type Unread = { items(): readonly Item[]; open(item: Item, mark: typeof MARK): void; active(): { Component: unknown; props: Props } | null };

const CH = '200000000000000001';
const MARK = { channelId: CH, count: 500, firstId: '300000000000000001', firstTs: 1_000 };
const OPENED_AT = 5_000;

// Solid's browser runtime, so reactive state runs as in a window.
const s = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const solid = createRequire(import.meta.url)('solid-js/dist/solid.cjs') as typeof import('solid-js');
  const [items, setItems] = solid.createSignal<Item[]>([]);
  const [channel, setChannel] = solid.createSignal<string | null>(null);
  const [self, setSelf] = solid.createSignal<string | null>(null);
  return { solid, items, setItems, channel, setChannel, self, setSelf, privacy: new Set<() => void>() };
});
vi.mock('solid-js', () => s.solid);
vi.mock('@/plugins/slots', () => ({ archiveUnreadItems: () => s.items() }));
vi.mock('../src/renderer/src/state/archive', () => ({ archiveChannelId: () => s.channel() }));
vi.mock('../src/renderer/src/state/ownMessages', () => ({ selfId: () => s.self() }));
vi.mock('../src/renderer/src/state/events', () => ({
  onAppEvent: (_type: string, listener: () => void) => (s.privacy.add(listener), () => s.privacy.delete(listener)),
}));

// Renderer module: imported by path so the node type-check doesn't follow it.
const path = '../src/renderer/src/state/archiveUnread';
const { createArchiveUnread } = (await import(path)) as { createArchiveUnread(): Unread };

const item = (id = 'summaries.catchUp'): Item => ({ id, label: 'Catch up', Component: () => null });
const mounted = (): { unread: Unread; dispose(): void } => s.solid.createRoot((dispose) => ({ unread: createArchiveUnread(), dispose }));

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(OPENED_AT);
  s.setChannel(CH);
  s.setSelf('me');
});
afterEach(() => vi.restoreAllMocks());

describe('archive unread actions', () => {
  it('freeze the range and click time once, and keep one instance until it closes', () => {
    const recap = item();
    s.setItems([recap]);
    const { unread, dispose } = mounted();
    expect(unread.items()).toEqual([recap]);
    unread.open(recap, MARK);
    const first = unread.active()!;
    expect(first.Component).toBe(recap.Component);
    expect(first.props).toMatchObject({ ...MARK, untilTs: OPENED_AT });
    vi.spyOn(Date, 'now').mockReturnValue(OPENED_AT + 1);
    unread.open(recap, { ...MARK, count: 800 });
    s.setChannel(CH);
    expect(unread.active()).toBe(first);
    first.props.onClose();
    expect(unread.active()).toBeNull();
    unread.open(recap, MARK);
    const second = unread.active();
    first.props.onClose();
    expect(unread.active()).toBe(second);
    dispose();
    expect(s.privacy.size).toBe(0);
  });

  it.each([
    ['channel', () => s.setChannel('200000000000000002')],
    ['identity', () => s.setSelf('someone else')],
    ['privacy', () => s.privacy.forEach((end) => end())],
    ['plugin off', () => s.setItems([])],
    ['plugin reload', () => s.setItems([item()])],
  ])('end on a %s change', (_change, change) => {
    const recap = item();
    s.setItems([recap]);
    const { unread, dispose } = mounted();
    unread.open(recap, MARK);
    change();
    expect(unread.active()).toBeNull();
    dispose();
  });
});
