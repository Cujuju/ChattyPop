import { DesktopUnreachableError } from '@shared/desktopConnection';
import { ArchiveChanges, changeSet, matchingChange, type ArchiveChangeSet, type ArchiveDeps } from './archiveChangeSet';
import type { ArchiveChange } from '@shared/contract';
import { ARCHIVE_REFRESH_MAX_WAIT_MS } from '@shared/archiveRefresh';

export interface ArchiveGate {
  accept(change: ArchiveChange): void;
  visibilityChanged(): void;
  reconnected(): void;
  dispose(): void;
}

/** One debounce, one flight, and one pending merged rerun; live-enabled views flush live changes on the leading edge. */
export function createArchiveGate(
  deps: ArchiveDeps,
  run: (change: ArchiveChangeSet, signal: AbortSignal) => unknown,
  guildOf: (channelId: string) => string | undefined,
  delay: number,
  report: (error: unknown) => void,
  now: () => number = Date.now,
): ArchiveGate {
  const pending = new ArchiveChanges();
  const liveDelay = deps.liveDelayMs;
  const bulkDelay = deps.delayMs ?? delay;
  let dirty = false;
  let connection = 0;
  let missed = false;
  let live = true;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerIsLive = false;
  let pendingLive = false;
  let lastLiveFlushAt = Number.NEGATIVE_INFINITY;
  let controller: AbortController | undefined;
  let running: ArchiveChange | undefined;
  /** When the oldest change no finished read has answered came. */
  let waitingSince: number | undefined;
  const shown = (): boolean => deps.shown?.() ?? true;
  const clearTimer = (): void => {
    clearTimeout(timer);
    timer = undefined;
    timerIsLive = false;
  };
  const flush = (): void => {
    clearTimer();
    if (!live || !dirty || busy || !shown()) return;
    dirty = false;
    missed = false;
    const startedOn = connection;
    const wasLive = pendingLive;
    pendingLive = false;
    busy = true;
    const change = matchingChange(pending.take(), deps, guildOf);
    if (!Object.keys(change.changes).length) { busy = false; waitingSince = undefined; return; }
    if (wasLive) lastLiveFlushAt = now();
    running = change;
    const mine = new AbortController();
    controller = mine;
    let result: unknown;
    try { result = run(changeSet(change), mine.signal); } catch (error) { report(error); }
    Promise.resolve(result).catch((error) => {
      if (mine.signal.aborted) return;
      if (liveDelay === undefined || !(error instanceof DesktopUnreachableError)) return report(error);
      // EventSource already consumed the notification. Keep its changes until another event or reconnect.
      pending.merge(change);
      missed = true;
      if (startedOn !== connection) dirty = true;
    }).finally(() => {
      busy = false;
      if (!mine.signal.aborted) waitingSince = dirty ? now() : undefined;
      controller = undefined;
      running = undefined;
      if (!live || !dirty || !shown() || timer !== undefined) return;
      if (pendingLive && liveDelay !== undefined) {
        const wait = lastLiveFlushAt + liveDelay - now();
        if (wait <= 0) flush();
        else { timerIsLive = true; timer = setTimeout(flush, wait); }
      } else {
        flush();
      }
    });
  };
  const accept = (change: ArchiveChange): void => {
    if (!live) return;
    const match = matchingChange(change, deps, guildOf);
    if (!Object.keys(match.changes).length) return;
    pending.merge(match);
    dirty = true;
    const isLive = liveDelay !== undefined && (match.liveChannelIds?.length ?? 0) > 0;
    if (isLive) {
      pendingLive = true;
      // Supersede any slower bulk timer even while a read is in flight so live work runs as soon as the read settles.
      if (!timerIsLive) clearTimer();
      if (!shown() || busy) return;
      const wait = lastLiveFlushAt + liveDelay - now();
      if (wait <= 0) flush();
      else if (!timerIsLive) {
        timerIsLive = true;
        timer = setTimeout(flush, wait);
      }
      return;
    }
    if (timerIsLive || pendingLive) return;
    waitingSince ??= now();
    const left = waitingSince + ARCHIVE_REFRESH_MAX_WAIT_MS - now();
    // Changes that never pause would cancel every read: once one is overdue it finishes, and the next debounces as usual.
    const finishing = running !== undefined && left <= 0;
    // An aborted read might not have answered its changes; its replacement must answer them as well.
    // Backfill can wait for a live read. Cancelling it would defer the live result until the bulk timer.
    if (running && !finishing && (liveDelay === undefined || !running.liveChannelIds?.length)) {
      pending.merge(running);
      controller?.abort();
    }
    clearTimer();
    timer = shown() ? setTimeout(flush, finishing ? bulkDelay : Math.max(0, Math.min(bulkDelay, left))) : undefined;
  };
  const visibilityChanged = (): void => {
    if (!live) return;
    if (!shown()) {
      clearTimer();
      if (running) { pending.merge(running); dirty = true; controller?.abort(); }
    } else if (dirty) {
      clearTimer();
      flush();
    }
  };
  const reconnected = (): void => {
    connection++;
    if (!missed) return;
    dirty = true;
    flush();
  };
  return { accept, visibilityChanged, reconnected, dispose: () => {
    live = false;
    clearTimer();
    controller?.abort();
  } };
}
