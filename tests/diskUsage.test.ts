// The archive's media size (archive status): a file removed between listing and measuring is skipped, and a failed
// scan is never remembered, so the next request walks again.
import { appendFileSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MS_PER_HOUR, MS_PER_MIN } from '@shared/units';
import { tempDir } from './helpers';

const fs = vi.hoisted(() => ({ statFailures: [] as NodeJS.ErrnoException[], statCalls: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    stat: async (...args: Parameters<typeof real.stat>) => {
      const found = await real.stat(...args);
      if (found.isDirectory()) return found; // files only: a folder's own time is read too
      fs.statCalls++;
      const failure = fs.statFailures.shift();
      if (failure) throw failure;
      return found;
    },
  };
});
const { DirSize } = await import('../src/core/diskUsage');

const FILE_BYTES = 6;
const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

function media(): string {
  const dir = tempDir();
  mkdirSync(join(dir, 'shard'));
  writeFileSync(join(dir, 'shard', 'file.bin'), Buffer.alloc(FILE_BYTES));
  writeFileSync(join(dir, 'other.bin'), Buffer.alloc(FILE_BYTES));
  return dir;
}

afterEach(() => {
  fs.statFailures.length = 0;
  fs.statCalls = 0;
  vi.useRealTimers();
});

describe('media folder size', () => {
  it('skips a file removed between listing and measuring', async () => {
    fs.statFailures.push(errno('ENOENT'));
    await expect(new DirSize(media()).get()).resolves.toBe(FILE_BYTES);
  });

  it('does not keep a failed scan: the next request walks again', async () => {
    const size = new DirSize(media());
    fs.statFailures.push(errno('EACCES'));
    await expect(size.get()).rejects.toThrow('EACCES');
    const before = fs.statCalls;
    await expect(size.get()).resolves.toBe(2 * FILE_BYTES);
    expect(fs.statCalls).toBeGreaterThan(before);
  });

  /** Each `read` is past the walk's own short cache, and long after the fixture's files were written. */
  const reader = (dir: string) => {
    let now = Date.now() + MS_PER_HOUR;
    vi.useFakeTimers({ toFake: ['Date'], now });
    const size = new DirSize(dir);
    return async (after = MS_PER_MIN): Promise<{ bytes: number; files: number }> => {
      vi.setSystemTime((now += after));
      fs.statCalls = 0;
      const bytes = await size.get();
      return { bytes, files: fs.statCalls };
    };
  };

  it('reads the files of a changed folder only: added, removed and replaced ones', async () => {
    const dir = media();
    const read = reader(dir);
    // Give each mutation its own settled timestamp even when the filesystem clock hasn't ticked.
    const changed = (folder: string): void => {
      const stamp = new Date(Date.now() - MS_PER_HOUR);
      utimesSync(folder, stamp, stamp);
    };
    expect(await read()).toEqual({ bytes: 2 * FILE_BYTES, files: 2 });
    expect(await read()).toEqual({ bytes: 2 * FILE_BYTES, files: 0 });

    writeFileSync(join(dir, 'shard', 'added.bin'), Buffer.alloc(FILE_BYTES));
    changed(join(dir, 'shard'));
    expect(await read()).toEqual({ bytes: 3 * FILE_BYTES, files: 2 });
    writeFileSync(join(dir, 'other.partial'), Buffer.alloc(3 * FILE_BYTES));
    renameSync(join(dir, 'other.partial'), join(dir, 'other.bin'));
    changed(dir);
    expect(await read()).toEqual({ bytes: 5 * FILE_BYTES, files: 1 });
    rmSync(join(dir, 'shard'), { recursive: true });
    changed(dir);
    expect(await read()).toEqual({ bytes: 3 * FILE_BYTES, files: 1 });
    expect(await read()).toEqual({ bytes: 3 * FILE_BYTES, files: 0 });
  });

  it('follows a file that is still being written, though its folder keeps its time', async () => {
    const dir = media();
    const read = reader(dir);
    const written = new Date(Date.now() + MS_PER_MIN); // the moment of the first read
    utimesSync(join(dir, 'other.bin'), written, written);
    expect(await read()).toMatchObject({ bytes: 2 * FILE_BYTES });
    appendFileSync(join(dir, 'other.bin'), Buffer.alloc(FILE_BYTES));
    expect(await read()).toMatchObject({ bytes: 3 * FILE_BYTES });
  });

  it('reads every file again after an hour, for disks that never move a folder\'s time', async () => {
    const dir = media();
    const read = reader(dir);
    await read();
    appendFileSync(join(dir, 'other.bin'), Buffer.alloc(FILE_BYTES));
    expect(await read(MS_PER_HOUR)).toEqual({ bytes: 3 * FILE_BYTES, files: 2 });
  });
});
