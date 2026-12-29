// The phone's expression sheet gives its place back to the keyboard: in the iPhone app it waits under the rising
// keyboard until that is up, and keeps its place when the field loses focus first; in a browser it closes at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHELL_NATIVE_GLOBAL } from '@plugin-sdk/shared';

vi.mock('@/state/ui', () => ({ inCompanion: true }));
vi.mock('@/state/composer', () => ({ composerFocus: () => 0 }));
vi.mock('@/state/ownMessages', () => ({ editingId: () => null }));
// A variable path keeps the renderer module out of the tests' node type-check.
const effectsPath = '../src/renderer/src/panels/chat/compose/composerEffects.ts';
const { createPicker, keyboardHasPlace } = (await import(effectsPath)) as {
  createPicker(): { picker: () => string | null; setPicker: (tab: 'emoji' | 'gif' | null) => void; yieldToKeyboard: () => void; stopYielding: () => void };
  keyboardHasPlace(published: number, shown: number, waitedMs: number): boolean;
};

const KEYBOARD_PX = 336;
/** Longer than the keyboard may take to announce itself. */
const PAST_ANNOUNCE_MS = 1000;

/** The page as the sheet reads it: the keyboard inset the app published and the one shown mid-easing, the clock, and its frames. */
const page = { published: '', shown: 0, now: 0, frames: new Map<number, () => void>(), nextFrame: 1 };
/** One frame passes, `ms` later. */
const frame = (ms = 16): void => {
  page.now += ms;
  const due = [...page.frames.values()];
  page.frames.clear();
  for (const run of due) run();
};
const inApp = (): void => void vi.stubGlobal('window', { [SHELL_NATIVE_GLOBAL]: {} });
const inBrowser = (): void => void vi.stubGlobal('window', {});

beforeEach(() => {
  Object.assign(page, { published: '', shown: 0, now: 0, nextFrame: 1 });
  page.frames.clear();
  vi.stubGlobal('document', { documentElement: { style: { getPropertyValue: () => page.published } } });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => `${page.shown}px` }));
  vi.stubGlobal('performance', { now: () => page.now });
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
    page.frames.set(page.nextFrame, run);
    return page.nextFrame++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void page.frames.delete(id));
});
afterEach(() => void vi.unstubAllGlobals());

describe('keyboardHasPlace', () => {
  it('waits while the announced keyboard is still easing up, however long', () => {
    expect(keyboardHasPlace(KEYBOARD_PX, KEYBOARD_PX - 1, PAST_ANNOUNCE_MS)).toBe(false);
    expect(keyboardHasPlace(KEYBOARD_PX, KEYBOARD_PX, 0)).toBe(true);
  });

  it('waits for a keyboard to announce itself, then gives up on one', () => {
    expect(keyboardHasPlace(0, 0, 0)).toBe(false);
    expect(keyboardHasPlace(0, 0, PAST_ANNOUNCE_MS)).toBe(true);
  });
});

describe('expression sheet yielding to the keyboard', () => {
  it('closes at once in a browser, whose keyboard resizes the page', () => {
    inBrowser();
    const { picker, setPicker, yieldToKeyboard } = createPicker();
    setPicker('emoji');
    yieldToKeyboard();
    expect(picker()).toBeNull();
  });

  it('stays under the app’s rising keyboard until it is up, past any fixed wait', () => {
    inApp();
    const { picker, setPicker, yieldToKeyboard } = createPicker();
    setPicker('emoji');
    yieldToKeyboard();
    frame();
    page.published = `${KEYBOARD_PX}px`;
    page.shown = KEYBOARD_PX / 2;
    frame(PAST_ANNOUNCE_MS);
    expect(picker()).toBe('emoji');
    page.shown = KEYBOARD_PX;
    frame();
    expect(picker()).toBeNull();
  });

  it('closes when no keyboard announces itself (a hardware keyboard)', () => {
    inApp();
    const { picker, setPicker, yieldToKeyboard } = createPicker();
    setPicker('emoji');
    yieldToKeyboard();
    frame();
    expect(picker()).toBe('emoji');
    frame(PAST_ANNOUNCE_MS);
    expect(picker()).toBeNull();
  });

  it('keeps its place when the field loses focus before the keyboard is up', () => {
    inApp();
    const { picker, setPicker, yieldToKeyboard, stopYielding } = createPicker();
    setPicker('emoji');
    yieldToKeyboard();
    stopYielding();
    frame(PAST_ANNOUNCE_MS);
    expect(picker()).toBe('emoji');
  });

  it('stays on a tab chosen while it was yielding', () => {
    inApp();
    const { picker, setPicker, yieldToKeyboard } = createPicker();
    setPicker('emoji');
    yieldToKeyboard();
    setPicker('gif');
    frame(PAST_ANNOUNCE_MS);
    expect(picker()).toBe('gif');
  });
});
