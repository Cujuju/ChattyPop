import type { ArchiveChangeSet } from '@plugin-sdk/renderer/archiveChangeSet';
import { visibilitySignal } from '@plugin-sdk/renderer/visibilitySignal';
import { pageShown } from '@plugin-sdk/renderer/panelShown';
import { withCallOptions } from '@plugin-sdk/renderer/callOptions';
import { createComputed, untrack } from 'solid-js';
import { onCleanup, ownedOrContained, reportFailure } from '@plugin-sdk/renderer/containment';
import { batchWrites, createStore } from '@plugin-sdk/renderer/containment';
import type { Accessor, Setter } from 'solid-js';
import { reconcile, unwrap } from 'solid-js/store';

/** Matches refetched list items by id to retain objects and For rows, preserving focus/scroll position. */
export function keyedById<T extends { id: string | number }>(init: T[] | undefined): [Accessor<T[]>, Setter<T[] | undefined>] {
  const [store, setStore] = createStore<{ items: T[] }>({ items: init ?? [] });
  // Untracked: Solid calls it inside the resource's loader, which would otherwise rerun on its own write.
  const set = (v?: T[] | ((prev: T[]) => T[] | undefined)): T[] => untrack(() => {
    const next = typeof v === 'function' ? v(unwrap(store.items)) : v;
    setStore('items', reconcile(next ?? [], { key: 'id' }));
    return store.items;
  });
  return [() => store.items, set as Setter<T[] | undefined>];
}

/** Rows oldest first (newest at the bottom); `reachedStart` once the oldest row is loaded. */
export interface PagedState<T> {
  items: T[];
  loading: boolean;
  reachedStart: boolean;
}

/** Rows an update leaves, and whether the oldest of them is the oldest there is. */
export interface Updated<T> {
  items: T[];
  reachedStart: boolean;
}

/** What a reload read. */
export interface Loaded<T> extends Updated<T> {
  /** Runs once the rows are in, also when a hidden view's reload is repeated later: whatever else must match the rows. */
  landed?(): void;
}

export interface PagedChangeOptions<T> {
  /** Every page belongs to its actual view visibility; mounted non-panel lists default to page visibility. */
  shown?: Accessor<boolean>;
  /** True only for newest-by-date ordering at the live end of the list. */
  chronological?: () => boolean;
  newestAtStart?: () => boolean;
  /** Descending Person lists page older rows from the last visual row. */
  oldestAtEnd?: boolean;
  atNewest?: () => boolean;
  newer?: (newest: T, signal?: AbortSignal) => Promise<T[]>;
  reload?: (signal?: AbortSignal) => Promise<unknown>;
}

export interface PagedList<T> {
  state: PagedState<T>;
  /** Inserts read past the newest cursor; other changes reload the first page. */
  applyChange(change: ArchiveChangeSet, signal?: AbortSignal): Promise<void>;
  /** Replaces rows from fetch results; superseded reloads return false without changes. One cut short by hiding returns false, then repeats once shown. */
  reload(fetch: (signal?: AbortSignal) => Promise<Loaded<T>>, signal?: AbortSignal, repeat?: () => Promise<void>): Promise<boolean>;
  /** Prepends the previous (older) page; resolves with how many rows were added (the view keeps its scroll anchor). */
  loadOlder(): Promise<number>;
  /** Appends newer pages and returns length; short pages reach newest. Returns null for missing fetchers, active loads or superseded reads. */
  loadNewer(): Promise<number | null>;
  /**
   * Applies fetched updates against current rows while preserving ids. Newer reloads/applied updates supersede stale
   * results with false. `apply` returns the rows, or the rows and whether they now reach the start (a reread of the
   * loaded span learns it too).
   */
  update<R>(fetch: (signal?: AbortSignal) => Promise<R>, apply: (result: R, items: readonly T[]) => T[] | Updated<T>): Promise<boolean>;
  /** Replaces the rows in place, keeping row identity by id; only for rows already in hand (no read since). */
  setItems(items: T[]): void;
  /** Clears a scope immediately and invalidates every in-flight page, including while its view is hidden. */
  reset(): void;
}

/** A list reads only while shown (hiding aborts `signal`), so its core calls take the interactive lane and end with the list. */
const shownRead = <R>(signal: AbortSignal, run: () => Promise<R>): Promise<R> => withCallOptions({ signal, priority: 'interactive' }, run);

/** Loads chronological lists newest page first. Generation tokens discard superseded pages/updates after filter, channel or privacy changes. */
export function createPagedList<T extends { id: string | number }>(
  pageSize: number,
  fetchOlder: (oldest: T, signal?: AbortSignal) => Promise<T[]>,
  fetchNewer?: (newest: T, signal?: AbortSignal) => Promise<T[]>,
  changeOptions: PagedChangeOptions<T> = {},
): PagedList<T> {
  const [state, setState] = createStore<PagedState<T>>({ items: [], loading: false, reachedStart: false });
  let generation = 0;
  let controller = new AbortController();
  /** Earlier updates cannot overwrite later applied reads. */
  let updates = 0;
  let appliedUpdate = 0;

  // Each direction loads on its own: a page of older rows in flight never holds up newer ones (or the reverse).
  let reloading = false;
  let olderBusy = false;
  let newerBusy = false;
  const showLoading = (): void => void setState('loading', reloading || olderBusy || newerBusy);

  let stale = false;
  const shown = changeOptions.shown ?? pageShown;
  const visibility = visibilitySignal(shown);
  const readSignal = (signal?: AbortSignal) => AbortSignal.any([controller.signal, visibility(), ...(signal ? [signal] : [])]);
  ownedOrContained(() => {
    createComputed(() => {
      const visible = shown();
      untrack(() => {
        if (!visible) {
          // The loaded rows still stand when only a page was cut short: scrolling, or the change that asked, reads it again.
          stale ||= reloading;
          controller.abort();
          generation++;
          reloading = olderBusy = newerBusy = false;
          showLoading();
        } else if (controller.signal.aborted) {
          controller = new AbortController();
          const before = generation;
          queueMicrotask(() => {
            if (stale && before === generation && shown() && lastReload) void lastReload().catch(reportFailure);
          });
        }
      });
    });
    onCleanup(() => { controller.abort(); generation++; });
  });

  // Repeat the owner's whole operation when it tracks work around the fetch (the Archive window).
  let lastReload: ((signal?: AbortSignal) => Promise<unknown>) | undefined;
  const reload: PagedList<T>['reload'] = async (fetch, signal, repeat) => {
    lastReload = repeat ?? ((nextSignal) => reload(fetch, nextSignal));
    if (!shown()) { stale = true; return false; }
    stale = false;
    controller.abort();
    controller = new AbortController();
    const activeSignal = readSignal(signal);
    const mine = ++generation;
    reloading = true;
    olderBusy = newerBusy = false;
    showLoading();
    try {
      activeSignal.throwIfAborted();
      const r = await shownRead(activeSignal, () => fetch(activeSignal));
      if (mine !== generation) return false;
      activeSignal.throwIfAborted();
      setState({ items: r.items, reachedStart: r.reachedStart });
      r.landed?.();
      return true;
    } catch (error) {
      if (!activeSignal.aborted) throw error;
      return false;
    } finally {
      if (mine === generation) {
        reloading = false;
        showLoading();
      }
    }
  };

  const loadOlder = async (): Promise<number> => {
    const atStart = changeOptions.oldestAtEnd ?? false;
    const oldest = atStart ? state.items.at(-1) : state.items[0];
    if (!oldest || reloading || olderBusy || state.reachedStart) return 0;
    const mine = generation;
    olderBusy = true;
    showLoading();
    const activeSignal = readSignal();
    try {
      activeSignal.throwIfAborted();
      const page = await shownRead(activeSignal, () => fetchOlder(oldest, activeSignal));
      if (mine !== generation) return 0;
      activeSignal.throwIfAborted();
      // An in-place refresh may have reached back past the row this page was asked from.
      const have = new Set(state.items.map((i) => i.id));
      const additions = page.filter((i) => !have.has(i.id));
      setState({ items: atStart ? [...state.items, ...additions] : [...additions, ...state.items], reachedStart: page.length < pageSize });
      return additions.length;
    } catch (error) {
      if (!activeSignal.aborted) throw error;
      return 0;
    } finally {
      if (mine === generation) {
        olderBusy = false;
        showLoading();
      }
    }
  };

  const loadNewer = async (): Promise<number | null> => {
    const newest = state.items.at(-1);
    if (!fetchNewer || !newest || reloading || newerBusy) return null;
    const mine = generation;
    newerBusy = true;
    showLoading();
    const activeSignal = readSignal();
    try {
      activeSignal.throwIfAborted();
      const page = await shownRead(activeSignal, () => fetchNewer(newest, activeSignal));
      if (mine !== generation) return null;
      activeSignal.throwIfAborted();
      if (!page.length) return 0;
      // An in-place refresh may have added some of these meanwhile.
      const have = new Set(state.items.map((i) => i.id));
      const additions = page.filter((i) => !have.has(i.id));
      if (additions.length) setState('items', [...state.items, ...additions]);
      return page.length;
    } catch (error) {
      if (!activeSignal.aborted) throw error;
      return null;
    } finally {
      if (mine === generation) {
        newerBusy = false;
        showLoading();
      }
    }
  };

  const setItems = (items: T[]): void => void setState('items', reconcile(items, { key: 'id' }));

  const update: PagedList<T>['update'] = async (fetch, apply) => {
    const mine = generation;
    const turn = ++updates;
    const activeSignal = readSignal();
    try {
      activeSignal.throwIfAborted();
      const result = await shownRead(activeSignal, () => fetch(activeSignal));
      if (mine !== generation || turn < appliedUpdate) return false;
      activeSignal.throwIfAborted();
      appliedUpdate = turn;
      batchWrites(() => {
        const next = apply(result, state.items);
        if (Array.isArray(next)) setItems(next);
        else { setItems(next.items); setState('reachedStart', next.reachedStart); }
      });
      return true;
    } catch (error) {
      if (!activeSignal.aborted) throw error;
      return false;
    }
  };

  const applyChange = async (change: ArchiveChangeSet, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return;
    const insertOnly = change.channelIds.size > 0 && [...change.channelIds].every((id) => id !== '' && change.insertOnly(id));
    if (insertOnly && changeOptions.chronological?.() !== false && changeOptions.atNewest?.() === false) return;
    const newer = changeOptions.newer ?? fetchNewer;
    if (!insertOnly || changeOptions.chronological?.() === false || !newer || !state.items.length) {
      try {
        if (changeOptions.reload) await changeOptions.reload(signal);
        else if (lastReload) await lastReload(signal);
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
      return;
    }
    const mine = generation;
    const activeSignal = readSignal(signal);
    try {
      activeSignal.throwIfAborted();
      let added: number;
      do {
        const atStart = changeOptions.newestAtStart?.() ?? false;
        const newest = atStart ? state.items[0]! : state.items.at(-1)!;
        const page = await shownRead(activeSignal, () => newer(newest, activeSignal));
        if (mine !== generation) return;
        activeSignal.throwIfAborted();
        const cursor = JSON.stringify(newest);
        const incoming = new Set(page.map((row) => row.id));
        const kept = state.items.filter((row) => !incoming.has(row.id));
        setItems(atStart ? [...page, ...kept] : [...kept, ...page]);
        added = page.length;
        // A source returning an unchanged full page must not spin indefinitely.
        if (JSON.stringify(atStart ? state.items[0] : state.items.at(-1)) === cursor) return;
      } while (added === pageSize);
    } catch (error) {
      if (!activeSignal.aborted) throw error;
    }
  };

  const reset = (): void => {
    controller.abort();
    if (untrack(shown)) controller = new AbortController(); // hidden: being shown opens one, and runs a reload asked for since
    stale = false;
    lastReload = undefined;
    generation++;
    reloading = olderBusy = newerBusy = false;
    setState({ items: [], loading: false, reachedStart: false });
  };
  return { state, reload, loadOlder, loadNewer, update, setItems, applyChange, reset };
}
