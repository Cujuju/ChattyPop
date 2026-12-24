import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MS_PER_HOUR } from '@shared/units';

/** Measuring walks the media tree; re-walk at most this often (status is requested on every archive change). */
const SCAN_TTL_MS = 30_000;
/** A folder is measured again while it or a file in it changed this recently: a file being written grows without moving its folder's time. */
const SETTLED_AFTER_MS = 30_000;
/** An unchanged folder's total is reused this long at most: some disks (exFAT) never move a folder's time. */
const REUSE_MAX_MS = MS_PER_HOUR;

/** Bytes on disk under a directory, measured from the filesystem (the truth), cached briefly. A failed scan is not cached. */
export class DirSize {
  private bytes = 0;
  private scannedAt = 0;
  private scanning: Promise<number> | undefined;

  private readonly root: Folder;

  constructor(dir: string) {
    this.root = new Folder(dir);
  }

  async get(): Promise<number> {
    if (Date.now() - this.scannedAt < SCAN_TTL_MS) return this.bytes;
    this.scanning ??= this.root.total()
      .then((b) => {
        this.bytes = b;
        this.scannedAt = Date.now();
        return b;
      })
      .finally(() => {
        this.scanning = undefined;
      });
    return this.scanning;
  }
}

/** Eviction and freeing remove files during a walk: a folder or file gone before it is read counts as empty. */
const ifPresent = <T>(read: Promise<T>, missing: T): Promise<T> =>
  read.catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return missing;
    throw err;
  });

/** One folder's files, as last measured. Adding, removing or replacing a file moves the folder's time; until then they aren't read again. */
class Folder {
  private mtimeMs = 0;
  private reuseUntil = 0;
  private fileBytes = 0;
  private folders = new Map<string, Folder>();

  constructor(private readonly dir: string) {}

  async total(): Promise<number> {
    const found = await ifPresent(stat(this.dir), null);
    if (!found) return 0;
    if (found.mtimeMs !== this.mtimeMs || Date.now() >= this.reuseUntil) await this.measure(found.mtimeMs);
    let total = this.fileBytes;
    for (const folder of this.folders.values()) total += await folder.total();
    return total;
  }

  /** `mtimeMs` was read before listing, so a change made meanwhile shows at the next walk. */
  private async measure(mtimeMs: number): Promise<void> {
    const now = Date.now();
    let bytes = 0;
    let changedAt = mtimeMs;
    const folders = new Map<string, Folder>();
    for (const e of await ifPresent(readdir(this.dir, { withFileTypes: true }), [])) {
      const path = join(this.dir, e.name);
      if (e.isDirectory()) folders.set(e.name, this.folders.get(e.name) ?? new Folder(path));
      const file = e.isFile() ? await ifPresent(stat(path), null) : null;
      if (!file) continue;
      bytes += file.size;
      changedAt = Math.max(changedAt, file.mtimeMs);
    }
    // Kept only once every read succeeded: a failed scan is not remembered.
    this.mtimeMs = mtimeMs;
    this.fileBytes = bytes;
    this.folders = folders;
    this.reuseUntil = now - changedAt > SETTLED_AFTER_MS ? now + REUSE_MAX_MS : 0;
  }
}
