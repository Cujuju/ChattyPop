// Plugin SDK, renderer: settings persisted in the archive's settings table, one factory for plugins and host stores alike.
import { DESKTOP_CONNECTED_EVENT } from '@shared/desktopConnection';
import { onCleanup, ownedOrContained } from './containment';
import { api } from '@/api';
import { createEffect, createSignal, on, untrack, type Accessor } from 'solid-js';
import { onAppEvent } from './appEvents';
import { holdFirstPaint } from './firstPaint';

export interface SettingOptions<T> {
  /** Seeds settings when stored values normalize to fallback. Rejected seeds write nothing and retry when seedWhen next becomes true. */
  seed?: () => Promise<T>;
  /** Whether `seed` can read now (e.g. its plugin is on and callable here). Reactive; seeding waits for it. Default: always. */
  seedWhen?: () => boolean;
}

export interface SettingExtras<T> {
  /** Merges fields into the current value (once the first read has it) and writes it back; settles when the write does. */
  patch: (p: Partial<T>) => Promise<void>;
  /** Settles with the first read: once the stored value is adopted (and seeded), or with that read's failure. */
  loaded: Promise<void>;
  /** A read or a pushed change supplied the stored value, including after recovery. */
  ready: Accessor<boolean>;
}

/** Archive-persisted signal starts with fallback, adopts normalized stored values, then writes changes. normalize must accept any input and return a valid value. */
export function createSetting<T>(
  key: string,
  fallback: T,
  normalize: (v: unknown) => T,
  opts: SettingOptions<T> = {},
): [Accessor<T>, (v: T) => Promise<void>, SettingExtras<T>] {
  return ownedOrContained(() => {
    const [value, setValue] = createSignal<T>(fallback);
    /** Nothing valid is stored and no write has filled it since load: a seed may fill it. */
    let unseeded = false;
    let seeding = false;
    /** A write or another window's change landed: the load's stored read is older than the value shown. */
    let changed = false;
    /** The read failed, so the value shown is not the stored one: writes are refused until a later read succeeds. */
    let unread = false;
    const [ready, setReady] = createSignal(false);
    /** A replacement computed from the fallback is unsafe if the first read fails or replaces that fallback. */
    const set = (v: T): Promise<void> => {
      if (unread) {
        readAgain();
        return Promise.reject(new Error('Your saved settings haven’t loaded yet. Try again in a moment.'));
      }
      if (reading && !changed) return reading.then(() => {
        if (!Object.is(untrack(value), fallback)) throw new Error('Your saved settings changed while loading. Try again.');
        return set(v);
      });
      changed = true;
      unseeded = false;
      const next = normalize(v);
      setValue(() => next);
      return Promise.resolve(api.core.setSetting(key, next));
    };
    const { seed, seedWhen = () => true } = opts;
    const trySeed = async (): Promise<void> => {
      if (!seed || !unseeded || seeding || !seedWhen()) return;
      seeding = true;
      try {
        const seeded = await seed();
        if (unseeded) await set(seeded);
      } catch {
        // Nothing stored; seedWhen turning true again retries.
      } finally {
        seeding = false;
      }
    };
    let reading: Promise<void> | null = null;
    const adopt = (): Promise<void> => (reading ??= api.core.getSetting(key).then((stored) => {
      unread = false;
      if (changed) return;
      const next = stored === undefined ? fallback : normalize(stored);
      if (stored !== undefined) setValue(() => next);
      unseeded = next === fallback;
      setReady(true);
    }, (error: unknown) => {
      unread = !changed;
      throw error;
    }).finally(() => (reading = null)));
    /** Repeats a failed read. `loaded` already reported the first failure. */
    const readAgain = (): void => {
      if (unread) void adopt().then(trySeed).catch(() => undefined);
    };
    // A read in flight as the connection returns may still fail, so it is judged once it settles.
    const reconnected = (): void => void (reading ?? Promise.resolve()).then(readAgain, readAgain);
    if (typeof window !== 'undefined') {
      window.addEventListener?.(DESKTOP_CONNECTED_EVENT, reconnected);
      onCleanup(() => window.removeEventListener?.(DESKTOP_CONNECTED_EVENT, reconnected));
    }
    const adopted = adopt();
    // The window's first paint shows the stored value, not the fallback (the default layout before the saved one).
    holdFirstPaint(adopted);
    const loaded = adopted.then(trySeed);
    if (seed && opts.seedWhen) createEffect(on(opts.seedWhen, (ready) => ready && void trySeed(), { defer: true }));
    // Another window (a panel window, or the main one) changed it.
    onAppEvent('setting-changed', (e) => {
      if (e.key !== key) return;
      const next = normalize(e.value);
      changed = true;
      unread = false;
      if (next !== fallback) unseeded = false;
      setValue(() => next);
      setReady(true);
    });
    // Only the first read is waited for: a later one follows a failure, when `p` may be worked out from the fallback shown.
    const patch = (p: Partial<T>): Promise<void> => (reading && !changed && !unread ? reading.then(() => patch(p)) : set({ ...value(), ...p }));
    return [value, set, { patch, loaded, ready }];
  });
}

/** Memo equality for id-list settings: same ids in the same order. */
export const sameIds = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);
