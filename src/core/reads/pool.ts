import { forkReadHelper, type ReadProcess } from './helperProcess';
import { serialize } from 'node:v8';
import { coreTask } from '../coreTask';
import type { ReadPriority } from '@shared/readPriority';
import type { HostRead, ReadCompute, ReadConnection, ReadControl, ReadQuery, ReadReply } from './protocol';
import type { ReadDiag } from './helperEntry';

/** Two concurrent background readers allow unrelated plugin/rollup lookups without multiplying archive scans. */
export const ARCHIVE_READ_BACKGROUND_SLOTS = 2;
/** Reserve one slot for interactive reads so background scans never stall channel switches or directory reads. */
export const ARCHIVE_READ_INTERACTIVE_RESERVED_SLOTS = 1;
/** Total reader slots across background capacity and the reserved interactive slot. */
export const ARCHIVE_READ_POOL_SIZE = ARCHIVE_READ_BACKGROUND_SLOTS + ARCHIVE_READ_INTERACTIVE_RESERVED_SLOTS;
/** Admit one waiting background query after eight interactive dispatches, bounding starvation without preempting native reads. */
export const ARCHIVE_READ_INTERACTIVE_BURST = 8;
/** Limit repeated abort/crash process churn; replacements are demand-driven after exit, and failed jobs are never retried. */
export const ARCHIVE_READ_RESPAWN_DELAY_MS = 50;
/** An abandoned read may finish for about what a replacement helper costs (spawn, open, cold cache: 270-730 ms measured); only longer ones are killed. */
export const ARCHIVE_READ_ABANDON_GRACE_MS = 250;
/** Wait briefly for an idle helper to close its SQLite handle cleanly before falling back to SIGKILL. */
const ARCHIVE_READ_CLOSE_GRACE_MS = 500;
/** Keep the end of a failed helper's error output: a startup error's cause fits; a long log can't grow core memory. */
export const ARCHIVE_READ_STDERR_TAIL_CHARS = 2_000;

interface Job extends ReadQuery {
  key: string;
  lane: ReadPriority;
  promise: Promise<unknown[]>;
  consumers: number;
  resolve(rows: unknown[]): void;
  reject(error: unknown): void;
  cleanups: Set<() => void>;
}
interface Slot {
  process: ReadProcess;
  job?: Job;
  lane?: ReadPriority;
  /** The helper has its archive open and is running the read. */
  running: boolean;
  /** Its read lost its last consumer: the slot takes no work until the helper replies, and keeps its lane. */
  abandoned: boolean;
  graceTimer?: NodeJS.Timeout;
  stopping: boolean;
  exited: Promise<void>;
}

export class ArchiveReadPool {
  private readonly slots = new Set<Slot>();
  private readonly queues: Record<ReadPriority, Job[]> = { interactive: [], background: [] };
  private readonly queued = new Map<string, Job>();
  private interactiveBurst = 0;
  private closed = false;
  private respawnAt = 0;
  private respawnTimer?: NodeJS.Timeout;

  constructor(private readonly connection: ReadConnection, private readonly entry: string, private readonly diag?: ReadDiag) {}

  read<R>(sql: string, params: ReadQuery['params'], signal?: AbortSignal, lane: ReadPriority = 'background'): Promise<R[]> {
    return this.enqueue({ sql, params }, signal, lane);
  }

  compute<R>(compute: ReadCompute, signal?: AbortSignal, lane: ReadPriority = 'background'): Promise<R[]> {
    return this.enqueue({ sql: '', params: [], compute }, signal, lane);
  }

  host<R>(host: HostRead, signal?: AbortSignal, lane: ReadPriority = 'background'): Promise<R[]> {
    return this.enqueue({ sql: '', params: [], host }, signal, lane);
  }

  // Queues are unbounded: a caller's fan-out waits its turn. Lanes keep interactive reads ahead; cancellation drops superseded work.
  private enqueue<R>(query: ReadQuery, signal: AbortSignal | undefined, lane: ReadPriority): Promise<R[]> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.closed) return Promise.reject(new Error('Archive reader is closed'));
    const normalized = Array.isArray(query.params) ? query.params : Object.fromEntries(Object.entries(query.params).sort(([a], [b]) => a.localeCompare(b)));
    const key = serialize([query.sql, normalized, query.compute, query.host, lane]).toString('base64');
    let job = this.queued.get(key);
    if (!job) {
      let resolve!: Job['resolve'];
      let reject!: Job['reject'];
      const promise = new Promise<unknown[]>((yes, no) => { resolve = yes; reject = no; });
      job = { ...structuredClone(query), key, lane, promise, resolve, reject, consumers: 0, cleanups: new Set() };
      this.queued.set(key, job);
      this.queues[lane].push(job);
    }
    const result = this.subscribe(job, signal);
    this.drain();
    return result as Promise<R[]>;
  }

  private subscribe(job: Job, signal?: AbortSignal): Promise<unknown[]> {
    job.consumers++;
    if (!signal) return job.promise;
    return new Promise((resolve, reject) => {
      const cleanup = (): void => { signal.removeEventListener('abort', abort); job.cleanups.delete(cleanup); };
      const abort = (): void => {
        cleanup();
        reject(signal.reason);
        if (--job.consumers) return;
        const queue = this.queues[job.lane];
        const index = queue.indexOf(job);
        if (index !== -1) { queue.splice(index, 1); this.queued.delete(job.key); }
        const slot = [...this.slots].find((s) => s.job === job);
        if (slot) this.abandon(slot);
        this.fail(job, signal.reason);
      };
      job.cleanups.add(cleanup);
      signal.addEventListener('abort', abort, { once: true });
      job.promise.then((rows) => { cleanup(); if (signal.aborted) reject(signal.reason); else resolve(rows); }, (error) => { cleanup(); reject(error); });
    });
  }

  private activeBackgroundSlots(): number {
    let count = 0;
    for (const slot of this.slots) if (slot.lane === 'background') count++;
    return count;
  }

  private dequeue(allowBackground: boolean): Job | undefined {
    const { interactive, background } = this.queues;
    const lane: ReadPriority = allowBackground && background.length && (!interactive.length || this.interactiveBurst >= ARCHIVE_READ_INTERACTIVE_BURST)
      ? 'background'
      : 'interactive';
    const job = this.queues[lane].shift();
    if (!job) return;
    this.queued.delete(job.key);
    this.interactiveBurst = lane === 'background' ? 0 : Math.min(this.interactiveBurst + 1, ARCHIVE_READ_INTERACTIVE_BURST);
    return job;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.respawnTimer);
    this.respawnTimer = undefined;
    this.cancel(new Error('Archive reader is closed'));
    for (const slot of this.slots) if (slot.abandoned) this.stop(slot); else this.gracefulClose(slot);
    await Promise.all([...this.slots].map((s) => s.exited));
  }

  cancel(error: Error): void {
    for (const queue of Object.values(this.queues)) for (const job of queue.splice(0)) this.fail(job, error);
    this.queued.clear();
    for (const slot of this.slots) {
      if (!slot.job) continue;
      this.fail(slot.job, error);
      slot.job = undefined;
      this.stop(slot);
    }
  }

  private fail(job: Job, error: unknown): void { job.reject(error); }

  private gracefulClose(slot: Slot): void {
    if (slot.stopping) return;
    slot.stopping = true;
    const fallback = setTimeout(coreTask('read helper stop', () => slot.process.kill('SIGKILL')), ARCHIVE_READ_CLOSE_GRACE_MS);
    fallback.unref();
    void slot.exited.then(() => clearTimeout(fallback));
    try {
      slot.process.send({ kind: 'close' } satisfies ReadControl, (error) => {
        if (error) { clearTimeout(fallback); slot.process.kill('SIGKILL'); }
      });
    } catch {
      clearTimeout(fallback);
      slot.process.kill('SIGKILL');
    }
  }

  /** Keeps the warm helper of a dropped read that ends soon. The grace starts once the read runs, so a starting helper isn't lost. */
  private abandon(slot: Slot): void {
    slot.job = undefined;
    slot.abandoned = true;
    if (slot.running) this.limitAbandoned(slot);
  }

  private limitAbandoned(slot: Slot): void {
    slot.graceTimer = setTimeout(coreTask('read helper stop', () => this.stop(slot)), ARCHIVE_READ_ABANDON_GRACE_MS);
    slot.graceTimer.unref();
  }

  private stop(slot: Slot): void {
    clearTimeout(slot.graceTimer);
    if (slot.stopping) return;
    slot.stopping = true;
    // SIGKILL targets only this owned read-only helper, never the app or its core process.
    slot.process.kill('SIGKILL');
  }

  private spawn(): Slot {
    const child = forkReadHelper(this.entry);
    const slot: Slot = { process: child, running: false, abandoned: false, stopping: false, exited: new Promise((resolve) => child.once('close', () => resolve())) };
    let stderr = '';
    child.stderr?.on('data', (data) => { stderr = (stderr + String(data)).slice(-ARCHIVE_READ_STDERR_TAIL_CHARS); });
    this.slots.add(slot);
    child.on('message', (reply: ReadReply) => {
      if (reply.kind === 'closed' || slot.stopping) return;
      if (reply.kind === 'started') {
        slot.running = true;
        if (slot.abandoned) this.limitAbandoned(slot);
        return;
      }
      slot.running = false;
      if (slot.abandoned) {
        clearTimeout(slot.graceTimer);
        if (reply.kind === 'error' && reply.fatal) { this.stop(slot); return; }
        slot.abandoned = false;
        slot.lane = undefined;
        this.drain();
        return;
      }
      if (!slot.job) return;
      const job = slot.job;
      slot.job = undefined;
      slot.lane = undefined;
      if (reply.kind === 'rows') job.resolve(reply.rows);
      else {
        if (reply.fatal) { slot.lane = job.lane; this.stop(slot); }
        job.reject(Object.assign(new Error(reply.message), { code: reply.code }));
      }
      this.drain();
    });
    child.on('error', (error) => {
      if (!slot.stopping) this.diag?.('archive-read-helper-error', { message: error.message, stderr: stderr.trim() });
      if (slot.job) this.fail(slot.job, error);
      slot.job = undefined;
      this.stop(slot);
    });
    child.on('close', (code, signal) => {
      clearTimeout(slot.graceTimer);
      // An exit core didn't ask for is a helper fault; its error output names the cause.
      if (!slot.stopping) this.diag?.('archive-read-helper-exit', { code, signal, stderr: stderr.trim() });
      if (slot.job) this.fail(slot.job, new Error('Archive read helper exited'));
      this.slots.delete(slot);
      if (!this.closed) { this.respawnAt = performance.now() + ARCHIVE_READ_RESPAWN_DELAY_MS; this.drain(); }
    });
    child.send(this.connection, (error) => { if (error) this.stop(slot); });
    return slot;
  }

  private drain(): void {
    if (this.closed) return;
    while (true) {
      const allowBackground = this.activeBackgroundSlots() < ARCHIVE_READ_BACKGROUND_SLOTS;
      const hasEligible = this.queues.interactive.length > 0 || (allowBackground && this.queues.background.length > 0);
      if (!hasEligible) return;
      let slot = [...this.slots].find((s) => !s.stopping && !s.job && !s.abandoned);
      if (!slot && this.slots.size < ARCHIVE_READ_POOL_SIZE) {
        const wait = this.respawnAt - performance.now();
        if (wait > 0) {
          this.respawnTimer ??= setTimeout(coreTask('read helper start', () => { this.respawnTimer = undefined; this.drain(); }), wait);
          return;
        }
        try { slot = this.spawn(); }
        catch (error) { this.fail(this.dequeue(allowBackground)!, error); continue; }
      }
      if (!slot) return;
      const job = this.dequeue(allowBackground);
      if (!job) return;
      slot.job = job;
      slot.lane = job.lane;
      const failed = (error: Error | null): void => {
        if (error && slot!.job === job) { this.fail(job, error); slot!.job = undefined; this.stop(slot!); }
      };
      try { slot.process.send({ sql: job.sql, params: job.params, compute: job.compute, host: job.host }, failed); }
      catch (error) { failed(error as Error); }
    }
  }
}
