// A read of one app-wide answer (a list, a status) many views share. A bare resource throws from every reader once a read fails.
import { createEffect, createMemo, createResource, createSignal, on, untrack, type Accessor, type Resource, type Setter } from 'solid-js';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { containedRoot, onCleanup, reportFailure } from './containment';
import { failure } from './settled';

/** Calls `reread` when the desktop is back and `r`'s last read failed. A read in flight at that moment is judged once it settles. */
export function rereadOnReconnect(r: Resource<unknown>, reread: () => unknown): void {
  if (typeof window === 'undefined') return;
  let overlapped = false;
  const connected = (): void => {
    if (r.state === 'errored') void reread();
    else overlapped = r.loading;
  };
  createEffect(on(() => r.state, (state) => {
    if (state !== 'errored' && state !== 'ready') return;
    const missed = overlapped && state === 'errored';
    overlapped = false;
    if (missed) void reread();
  }));
  window.addEventListener?.(DESKTOP_CONNECTED_EVENT, connected);
  onCleanup(() => window.removeEventListener?.(DESKTOP_CONNECTED_EVENT, connected));
}

export interface KeptRead<T> {
  /** The newest answer: the one before while a read runs or after it failed, the initial value before any. Never throws. Reactive. */
  (): T;
  /** An answer has arrived, so an empty one is not just the initial value. Reactive. */
  readonly loaded: boolean;
  /** Why the last read failed; null while it didn't. Reactive. */
  readonly failure: string | null;
  /** Changes during a read share one following read. Settles after that read succeeds or fails. */
  refetch(): Promise<void>;
}

/** Where an answer is kept: a signal, or a store that keeps unchanged items' identity. */
type AnswerStorage<T> = (initial: T) => [Accessor<T>, Setter<T | undefined>];

/** Reads `fetch` now and on each refetch, for as long as the window lives. `storage` holds the answer (default: a signal). */
export function keptRead<T>(fetch: () => Promise<T>, initial: T, storage?: AnswerStorage<T>): KeptRead<T>;
export function keptRead<T>(fetch: () => Promise<T>): KeptRead<T | undefined>;
export function keptRead<T>(fetch: () => Promise<T>, initial?: T, storage: AnswerStorage<T> = createSignal as AnswerStorage<T>): KeptRead<T> {
  return containedRoot(() => {
    // Read here, not through the resource, whose accessor throws after a failed read.
    const [value, setValue] = storage(initial as T);
    const load = async (): Promise<T> => {
      try {
        return await fetch();
      } catch (error) {
        // Lost with the connection: no fault of the page, and each reconnect could add one to its few error reports.
        if (!(error instanceof DesktopUnreachableError)) reportFailure(error);
        throw error;
      }
    };
    let flight: Promise<void>;
    let queued: Promise<void> | undefined;
    const [read, { refetch }] = createResource<T>(() => {
      const answer = load();
      // Both outcomes release queued callers after Solid has published the result.
      flight = answer.then(() => undefined, () => undefined);
      return answer;
    }, { storage: () => [value, setValue] });
    const run = async (): Promise<void> => {
      queued = undefined;
      await refetch(false);
    };
    const refresh = (): Promise<void> => {
      if (queued) return queued;
      if (!untrack(() => read.loading)) return run();
      return (queued = flight.then(run));
    };
    const loaded = createMemo<boolean>((before) => before || read.state === 'ready', false);
    rereadOnReconnect(read, refresh);
    return Object.defineProperties(() => value(), {
      loaded: { get: loaded },
      failure: { get: () => failure(read) },
      refetch: { value: refresh },
    }) as KeptRead<T>;
  });
}
