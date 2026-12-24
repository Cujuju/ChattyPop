import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadPriority } from '../src/shared/readPriority';
import type { ReadControl, ReadQuery } from '../src/core/reads/protocol';

const fixture = vi.hoisted(() => ({ children: [] as FakeChild[] }));
class FakeChild extends EventEmitter {
  sent: ReadQuery[] = [];
  closedGracefully = false;
  stderr = new EventEmitter();
  kill = vi.fn(() => { queueMicrotask(() => this.emit('close')); return true; });
  send(message: ReadQuery | ReadControl, done: (error: Error | null) => void): void {
    if ('sql' in message) this.sent.push(message);
    else if ('kind' in message && message.kind === 'close') {
      this.closedGracefully = true;
      queueMicrotask(() => this.emit('close'));
    }
    done(null);
  }
  start(): void { this.emit('message', { kind: 'started' }); }
  finish(): void { this.emit('message', { kind: 'rows', rows: [{ done: this.sent.at(-1)!.sql }] }); }
}
vi.mock('../src/core/reads/helperProcess', () => ({ forkReadHelper: () => { const child = new FakeChild(); fixture.children.push(child); return child; } }));
const { ArchiveReadPool, ARCHIVE_READ_BACKGROUND_SLOTS, ARCHIVE_READ_POOL_SIZE, ARCHIVE_READ_RESPAWN_DELAY_MS, ARCHIVE_READ_INTERACTIVE_BURST, ARCHIVE_READ_ABANDON_GRACE_MS } = await import('../src/core/reads/pool');
let pool: InstanceType<typeof ArchiveReadPool>;
const jobs: Promise<unknown>[] = [];
const read = (sql: string, lane: ReadPriority = 'background', signal?: AbortSignal) => {
  const work = pool.read(sql, [], signal, lane);
  jobs.push(work.catch(() => undefined));
  return work;
};
beforeEach(() => { fixture.children.length = 0; pool = new ArchiveReadPool({ path: 'unused', key: null }, 'unused-entry'); });
afterEach(async () => { await pool.close(); await Promise.all(jobs.splice(0)); });
/** Past the grace an abandoned read gets. */
const graceOver = () => new Promise((r) => setTimeout(r, ARCHIVE_READ_ABANDON_GRACE_MS * 1.5));
const occupy = () => { void read('active-a'); void read('active-b'); };
const occupyAll = () => { occupy(); void read('active-interactive', 'interactive'); };

describe('archive read lane contracts', () => {
  it('settles every shared consumer when one fulfillment aborts another', async () => {
    occupy();
    const control = new AbortController();
    const first = read('shared-reply');
    void first.then(() => control.abort(new Error('cancel during fulfillment')));
    const second = read('shared-reply', 'background', control.signal);
    const third = read('shared-reply', 'background', new AbortController().signal);
    const child = fixture.children[0]!;
    child.finish();
    child.finish();
    await expect(first).resolves.toEqual([{ done: 'shared-reply' }]);
    await expect(second).rejects.toBe(control.signal.reason);
    await expect(third).resolves.toEqual([{ done: 'shared-reply' }]);
  });

  it('dispatches interactive work ahead of queued background work', async () => {
    occupyAll();
    void read('background');
    const visible = read('interactive', 'interactive');
    const child = fixture.children[0]!;
    child.finish();
    expect(child.sent.at(-1)!.sql).toBe('interactive');
    child.finish();
    await expect(visible).resolves.toEqual([{ done: 'interactive' }]);
    expect(child.sent.at(-1)!.sql).toBe('background');
  });

  it('reserves an interactive slot so busy background reads never block interactive queries', async () => {
    occupy();
    const queuedBg = read('background-queued');
    expect(fixture.children).toHaveLength(ARCHIVE_READ_BACKGROUND_SLOTS);
    const interactive = read('channel-switch', 'interactive');
    expect(fixture.children).toHaveLength(ARCHIVE_READ_POOL_SIZE);
    const reserved = fixture.children[ARCHIVE_READ_POOL_SIZE - 1]!;
    expect(reserved.sent.at(-1)!.sql).toBe('channel-switch');
    reserved.finish();
    await expect(interactive).resolves.toEqual([{ done: 'channel-switch' }]);
    // Background work must not steal the reserved interactive slot while background slots are full.
    expect(reserved.sent).toHaveLength(1);
    fixture.children[0]!.finish();
    expect(fixture.children[0]!.sent.at(-1)!.sql).toBe('background-queued');
    fixture.children[0]!.finish();
    await expect(queuedBg).resolves.toEqual([{ done: 'background-queued' }]);
  });

  it('keeps the reserved interactive slot free while an aborted background helper is still exiting', async () => {
    const abortA = new AbortController();
    const bgA = read('bg-a', 'background', abortA.signal);
    void read('bg-b', 'background');
    // Spawn and finish an interactive read so the reserved 3rd slot sits idle.
    const warmup = read('warmup', 'interactive');
    const reserved = fixture.children[ARCHIVE_READ_POOL_SIZE - 1]!;
    reserved.finish();
    await expect(warmup).resolves.toEqual([{ done: 'warmup' }]);

    const queuedBg = read('bg-queued', 'background');
    // Delay close on slot A so it remains in the pool as stopping when drain() runs.
    let finishExit!: () => void;
    fixture.children[0]!.kill.mockImplementationOnce(() => {
      finishExit = () => fixture.children[0]!.emit('close');
      return true;
    });
    fixture.children[0]!.start();
    abortA.abort(new Error('abort bg-a'));
    await expect(bgA).rejects.toBe(abortA.signal.reason);
    await graceOver();

    // Queued background work must NOT take the idle reserved slot while slot A is exiting.
    expect(reserved.sent).toHaveLength(1);
    const interactive = read('urgent-interactive', 'interactive');
    expect(reserved.sent.at(-1)!.sql).toBe('urgent-interactive');
    reserved.finish();
    await expect(interactive).resolves.toEqual([{ done: 'urgent-interactive' }]);

    // Once slot A exits, background capacity opens and queued background work dispatches onto the idle warm helper.
    finishExit();
    expect(reserved.sent.at(-1)!.sql).toBe('bg-queued');
    reserved.finish();
    await expect(queuedBg).resolves.toEqual([{ done: 'bg-queued' }]);
  });

  it('closes idle helpers gracefully on pool.close() while killing busy ones', async () => {
    const done = read('quick');
    fixture.children[0]!.finish();
    await expect(done).resolves.toEqual([{ done: 'quick' }]);
    void read('stuck');
    // Slot 0 reused for 'stuck' (busy); spawn a second slot and let it become idle.
    const second = read('second');
    fixture.children[1]!.finish();
    await expect(second).resolves.toEqual([{ done: 'second' }]);
    await pool.close();
    expect(fixture.children[0]!.kill).toHaveBeenCalledOnce();
    expect(fixture.children[1]!.closedGracefully).toBe(true);
    expect(fixture.children[1]!.kill).not.toHaveBeenCalled();
  });

  it('shares an identical queued promise within its lane', () => {
    occupy();
    const first = read('same');
    expect(read('same')).toBe(first);
    expect(read('same', 'interactive')).not.toBe(first);
  });

  it('queues a large fan-out instead of rejecting any of it', async () => {
    occupy();
    const FAN_OUT = 64;
    const fan = Array.from({ length: FAN_OUT }, (_, i) => read(`fan-${i}`));
    for (let done = 0; done < FAN_OUT + 2; done++) fixture.children[done % 2]!.finish();
    const rows = await Promise.all(fan);
    expect(rows.map((r) => (r as { done: string }[])[0]!.done)).toEqual(fan.map((_, i) => `fan-${i}`));
  });

  it('bounds background starvation while interactive reads keep arriving', () => {
    occupyAll();
    void read('background');
    for (let i = 0; i <= ARCHIVE_READ_INTERACTIVE_BURST; i++) void read(`visible-${i}`, 'interactive');
    const child = fixture.children[0]!;
    for (let i = 0; i <= ARCHIVE_READ_INTERACTIVE_BURST; i++) {
      child.finish();
      if (child.sent.at(-1)!.sql === 'background') break;
      void read(`new-visible-${i}`, 'interactive');
    }
    expect(child.sent.at(-1)!.sql).toBe('background');
  });

  it('keeps the warm helper of an abandoned read that ends within its grace, and never delivers its rows', async () => {
    const reload = new AbortController();
    const old = Array.from({ length: ARCHIVE_READ_POOL_SIZE }, (_, i) => read(`old-${i}`, 'interactive', reload.signal));
    for (const child of fixture.children) child.start();
    reload.abort(new Error('page reloaded'));
    for (const work of old) await expect(work).rejects.toBe(reload.signal.reason);
    // Every slot is still busy with an abandoned read: the new page's read waits for the first to end.
    const fresh = read('fresh', 'interactive');
    expect(fixture.children.flatMap((child) => child.sent).some((q) => q.sql === 'fresh')).toBe(false);
    const child = fixture.children[1]!;
    child.finish();
    expect(child.sent.at(-1)!.sql).toBe('fresh');
    child.finish();
    await expect(fresh).resolves.toEqual([{ done: 'fresh' }]);
    fixture.children[0]!.finish();
    fixture.children[2]!.finish();
    await graceOver();
    expect(fixture.children).toHaveLength(ARCHIVE_READ_POOL_SIZE);
    expect(fixture.children.some((c) => c.kill.mock.calls.length)).toBe(false);
  });

  it('starts the grace when the abandoned read runs, so a helper still opening the archive is kept', async () => {
    const control = new AbortController();
    const dropped = read('dropped', 'background', control.signal);
    control.abort(new Error('dropped while starting'));
    await expect(dropped).rejects.toBe(control.signal.reason);
    const child = fixture.children[0]!;
    await graceOver();
    expect(child.kill).not.toHaveBeenCalled();
    child.start();
    await graceOver();
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('kills a helper still on an abandoned read when the pool closes', async () => {
    const control = new AbortController();
    const dropped = read('dropped', 'background', control.signal);
    fixture.children[0]!.start();
    control.abort(new Error('dropped'));
    await expect(dropped).rejects.toBe(control.signal.reason);
    await pool.close();
    expect(fixture.children[0]!.kill).toHaveBeenCalledOnce();
  });

  it('drops queued cancelled work and kills only the active cancelled helper', async () => {
    const active = new AbortController(), queued = new AbortController();
    const running = read('active', 'background', active.signal);
    void read('other');
    const waiting = read('queued', 'background', queued.signal);
    queued.abort(new Error('drop queued'));
    await expect(waiting).rejects.toBe(queued.signal.reason);
    expect(fixture.children.every((child) => !child.kill.mock.calls.length)).toBe(true);
    active.abort(new Error('stop active'));
    await expect(running).rejects.toBe(active.signal.reason);
    fixture.children[0]!.start();
    await graceOver();
    expect(fixture.children[0]!.kill).toHaveBeenCalledOnce();
    expect(fixture.children[1]!.kill).not.toHaveBeenCalled();
    fixture.children[1]!.finish();
    expect(fixture.children.flatMap((child) => child.sent).some((q) => q.sql === 'queued')).toBe(false);
  });

  it('retains shared work until its last consumer cancels', async () => {
    occupy();
    const a = new AbortController(), b = new AbortController();
    const first = read('shared', 'background', a.signal);
    const second = read('shared', 'background', b.signal);
    a.abort();
    await expect(first).rejects.toBe(a.signal.reason);
    const child = fixture.children[0]!;
    child.finish();
    expect(child.sent.at(-1)!.sql).toBe('shared');
    expect(child.kill).not.toHaveBeenCalled();
    b.abort();
    await expect(second).rejects.toBe(b.signal.reason);
    child.start();
    await graceOver();
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('logs a helper exit core did not ask for, with its error output, and fails its read', async () => {
    const diag = vi.fn();
    pool = new ArchiveReadPool({ path: 'unused', key: null }, 'unused-entry', diag);
    const crashed = read('crashes');
    const child = fixture.children[0]!;
    child.stderr.emit('data', "Error: Cannot find module 'archiveReadProcess.js'\n");
    child.emit('close', 1, null);
    await expect(crashed).rejects.toThrow('Archive read helper exited');
    expect(diag).toHaveBeenCalledWith('archive-read-helper-exit', { code: 1, signal: null, stderr: "Error: Cannot find module 'archiveReadProcess.js'" });
    const aborted = new AbortController();
    const cancelled = read('cancelled', 'background', aborted.signal);
    await new Promise((r) => setTimeout(r, ARCHIVE_READ_RESPAWN_DELAY_MS * 2));
    aborted.abort();
    await expect(cancelled).rejects.toBe(aborted.signal.reason);
    await new Promise((r) => setTimeout(r));
    expect(diag).toHaveBeenCalledOnce();
  });

  it('reports a spawn error before stopping the helper, without misreporting its requested exit', async () => {
    const diag = vi.fn();
    pool = new ArchiveReadPool({ path: 'unused', key: null }, 'unused-entry', diag);
    const pending = read('spawn fails');
    const failed = new Error('spawn ENOENT');
    fixture.children[0]!.emit('error', failed);
    await expect(pending).rejects.toBe(failed);
    await Promise.resolve();
    expect(diag).toHaveBeenCalledExactlyOnceWith('archive-read-helper-error', { message: failed.message, stderr: '' });
  });
});
