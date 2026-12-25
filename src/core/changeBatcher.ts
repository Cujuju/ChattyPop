// Coalesces archive write notifications: live gateway/owner writes flush on the leading edge (setImmediate) with a short
// flood cooldown, while background sync/backfill writes keep the wider burst window.
import { ArchiveChanges, type ArchiveChangeOptions, type ChangedRows } from '@shared/archiveChanges';
import type { ArchiveChange, ArchiveChangeKind } from '@shared/contract';
import { coreTask } from './coreTask';

/** Coalesces bursts of background archive writes (sync/backfill/READY) into one UI refresh. */
export const CHANGE_EVENT_DEBOUNCE_MS = 250;
/** Cooldown after a live flush so rapid gateway floods cap at ≤20 emits/s while single live events flush immediately. */
export const LIVE_CHANGE_COALESCE_MS = 50;

export type TouchedPartition = { channelId: string; utcDay: string };

export class ChangeBatcher {
  private readonly changed = new ArchiveChanges();
  private timer: NodeJS.Timeout | undefined;
  private immediate: NodeJS.Immediate | undefined;
  private timerKind: 'live' | 'bulk' | null = null;
  private hasLive = false;
  private lastLiveFlushAt = Number.NEGATIVE_INFINITY;
  private readonly flushTask = coreTask('archive changes', () => this.flush());

  constructor(
    private readonly onFlush: (changes: ArchiveChange, touched: TouchedPartition[]) => void,
    private readonly now: () => number = Date.now,
  ) {}

  add(rows: ChangedRows, kinds: readonly ArchiveChangeKind[], opts?: ArchiveChangeOptions): void {
    if (!kinds.length) return;
    this.changed.add(rows, kinds, opts);
    if (opts?.live) {
      this.hasLive = true;
      if (this.immediate) return;
      const wait = this.lastLiveFlushAt + LIVE_CHANGE_COALESCE_MS - this.now();
      if (wait <= 0) {
        this.clearTimer();
        this.immediate = setImmediate(this.flushTask);
      } else if (this.timerKind !== 'live') {
        this.clearTimer();
        this.timerKind = 'live';
        this.timer = setTimeout(this.flushTask, wait);
      }
      return;
    }
    if (!this.immediate && !this.timer) {
      this.timerKind = 'bulk';
      this.timer = setTimeout(this.flushTask, CHANGE_EVENT_DEBOUNCE_MS);
    }
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerKind = null;
  }

  private flush(): void {
    this.clearTimer();
    if (this.immediate) clearImmediate(this.immediate);
    this.immediate = undefined;
    if (this.hasLive) {
      this.lastLiveFlushAt = this.now();
      this.hasLive = false;
    }
    const changes = this.changed.take();
    const touched = this.changed.takeTouched();
    if (Object.keys(changes.changes).length) this.onFlush(changes, touched);
  }

  dispose(): void {
    this.clearTimer();
    if (this.immediate) clearImmediate(this.immediate);
    this.immediate = undefined;
  }
}
