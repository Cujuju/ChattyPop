// The first thumbnails get exclusive page-building time until paint or scrolling requests the next page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHELL_PHOTOS_PAGE_MAX } from '@plugin-sdk/shared';

// Plain signals: the library reads and writes them outside any component.
vi.mock('solid-js', () => ({
  createSignal: <T,>(initial: T) => {
    let value = initial;
    return [() => value, (next: T | ((prev: T) => T)) => (value = typeof next === 'function' ? (next as (prev: T) => T)(value) : next)];
  },
}));
vi.mock('@plugin-sdk/renderer/containment', () => ({
  batchWrites: (fn: () => void) => fn(),
  onCleanup: (fn: () => void) => state.cleanup.push(fn),
}));
// Hoisted with the mock that reads them.
const { TOTAL, FIRST_PAGE, state } = vi.hoisted(() => ({
  TOTAL: 500,
  FIRST_PAGE: 16,
  state: { asked: [] as [number, number][], changed: () => undefined as void, cleanup: [] as (() => void)[], access: 'full' },
}));
vi.mock('@/ui/format', () => ({ errorText: String }));
vi.mock('@/phone/photoLibrary', () => ({
  manageLimitedPhotos: async () => 'full',
  onPhotoLibraryChange: (changed: () => void) => { state.changed = changed; return () => undefined; },
  photoAccess: async () => state.access,
  requestPhotoAccess: async () => 'full',
  recentPhotos: async (offset: number, limit: number) => {
    state.asked.push([offset, limit]);
    const end = Math.min(TOTAL, offset + limit);
    return { assets: Array.from({ length: end - offset }, (_, i) => ({ id: `p${offset + i}`, kind: 'photo', duration: 0 })), total: TOTAL };
  },
}));
// A variable path keeps the renderer module (its kit imports) out of the node type-check.
const libraryPath = '../src/renderer/src/panels/chat/compose/mediaLibrary.ts';
const { createMediaLibrary } = (await import(libraryPath)) as {
  createMediaLibrary(): { assets(): unknown[]; more(): Promise<void>; firstPaint(): void };
};

const settle = () => new Promise((r) => setTimeout(r, 0));
const frames = new Map<number, () => void>();
let nextFrame = 0;
const frame = (): void => {
  const ready = [...frames.values()];
  frames.clear();
  for (const callback of ready) callback();
};
const paint = (): void => { frame(); frame(); };

describe('createMediaLibrary', () => {
  beforeEach(() => {
    state.asked.length = 0;
    state.cleanup.length = 0;
    state.access = 'full';
    frames.clear();
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('fetches no follow-up before the first-paint trigger, then requests it once', async () => {
    const lib = createMediaLibrary();
    await settle();
    await settle();
    expect(state.asked).toEqual([[0, FIRST_PAGE]]);
    expect(lib.assets()).toHaveLength(FIRST_PAGE);
    lib.firstPaint();
    await settle();
    expect(state.asked).toHaveLength(1);
    frame();
    await settle();
    expect(state.asked).toHaveLength(1);
    frame();
    await settle();
    lib.firstPaint();
    paint();
    await settle();
    expect(state.asked).toEqual([[0, FIRST_PAGE], [FIRST_PAGE, SHELL_PHOTOS_PAGE_MAX]]);
    expect(lib.assets()).toHaveLength(FIRST_PAGE + SHELL_PHOTOS_PAGE_MAX);
  });

  it('lets scrolling fetch more before thumbnails paint', async () => {
    const lib = createMediaLibrary();
    await settle();
    await lib.more();
    expect(state.asked).toEqual([[0, FIRST_PAGE], [FIRST_PAGE, SHELL_PHOTOS_PAGE_MAX]]);
  });

  it('defers the follow-up again after the library changes and keeps existing asset objects', async () => {
    const lib = createMediaLibrary();
    await settle();
    const first = lib.assets()[0];
    lib.firstPaint();
    paint();
    await settle();
    state.changed();
    await settle();
    expect(lib.assets()[0]).toBe(first);
    expect(state.asked).toEqual([[0, FIRST_PAGE], [FIRST_PAGE, SHELL_PHOTOS_PAGE_MAX], [0, FIRST_PAGE]]);
    lib.firstPaint();
    paint();
    await settle();
    expect(state.asked.at(-1)).toEqual([FIRST_PAGE, SHELL_PHOTOS_PAGE_MAX]);
  });

  it('does not request assets without access or after the sheet closes', async () => {
    state.access = 'denied';
    const denied = createMediaLibrary();
    await settle();
    denied.firstPaint();
    paint();
    await denied.more();
    expect(state.asked).toEqual([]);
    state.access = 'full';
    const closed = createMediaLibrary();
    await settle();
    closed.firstPaint();
    for (const cleanup of state.cleanup) cleanup();
    closed.firstPaint();
    paint();
    await closed.more();
    expect(state.asked).toEqual([[0, FIRST_PAGE]]);
    expect(frames.size).toBe(0);
  });
});
