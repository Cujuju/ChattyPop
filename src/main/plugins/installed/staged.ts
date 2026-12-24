// Applies staged installs/updates/removals before loading plugins. Idempotent rename/delete steps recover crashes; failed steps defer that plugin’s remaining work.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HELD_DIR, REMOVED_DIR, STAGED_DIR, TRASH_DIR } from '@shared/installedPlugins';
import { PLUGIN_ID_PATTERN } from '@shared/plugins';

/** Plugin ids named by `root`'s installer folder `name`; other names (another tool's files) are left alone. null: unlistable, reported. */
function idsIn(root: string, name: string, onError: (id: string, err: unknown) => void): string[] | null {
  const dir = join(root, name);
  try {
    return existsSync(dir) ? readdirSync(dir).filter((entry) => PLUGIN_ID_PATTERN.test(entry)).sort() : [];
  } catch (err) {
    onError(name, err);
    return null;
  }
}

/** The number of plugin `id`'s newest folder in `trash`, where failed starts may leave several: `<id>` is 0, `<id>.<n>` is n. -1 without any. */
function newestIn(trash: string, id: string): number {
  if (!existsSync(trash)) return -1;
  const numbers = readdirSync(trash).map((name) => (name === id ? 0 : name.startsWith(`${id}.`) ? Number(name.slice(id.length + 1)) : NaN));
  return Math.max(-1, ...numbers.filter(Number.isInteger));
}

const trashPath = (trash: string, id: string, n: number): string => join(trash, n === 0 ? id : `${id}.${n}`);

/** Moves plugin `id`'s folder into the trash, when it is installed. */
function discard(root: string, id: string): void {
  const dir = join(root, id);
  if (!existsSync(dir)) return;
  const trash = join(root, TRASH_DIR);
  mkdirSync(trash, { recursive: true });
  renameSync(dir, trashPath(trash, id, newestIn(trash, id) + 1));
}

/** Puts plugin `id`'s staged copy in place of the installed one. When that fails, the copy last taken out goes back, also one a crash left in the trash. */
function promote(root: string, id: string): void {
  const dir = join(root, id);
  discard(root, id);
  try {
    renameSync(join(root, STAGED_DIR, id), dir);
  } catch (err) {
    const trash = join(root, TRASH_DIR);
    const newest = newestIn(trash, id);
    if (newest >= 0) renameSync(trashPath(trash, id, newest), dir);
    throw err;
  }
}

/** Settles held staged copies: discard when replacement exists, otherwise restore to staged. Returns ids still held after failures; null when unlistable. */
function settleHeld(root: string, onError: (id: string, err: unknown) => void): Set<string> | null {
  const blocked = new Set<string>();
  const held = idsIn(root, HELD_DIR, onError);
  if (!held) return null;
  for (const id of held) {
    const held = join(root, HELD_DIR, id);
    try {
      if (existsSync(join(root, STAGED_DIR, id))) rmSync(held, { recursive: true, force: true });
      else {
        mkdirSync(join(root, STAGED_DIR), { recursive: true });
        renameSync(held, join(root, STAGED_DIR, id));
      }
    } catch (err) {
      onError(id, err);
      blocked.add(id);
    }
  }
  return blocked;
}

/**
 * Settles held copies, applies removal markers then staged installs, and empties trash unless a step failed. Reports failures and defers
 * that plugin’s later steps until next startup. An unlistable held or removal folder defers every staged install, since any may be blocked.
 */
export function applyStaged(root: string, report: (id: string, err: unknown) => void): void {
  let failed = false;
  const onError = (id: string, err: unknown): void => {
    failed = true;
    report(id, err);
  };
  const blocked = settleHeld(root, onError);
  const removed = blocked && idsIn(root, REMOVED_DIR, onError);
  if (blocked && removed) {
    for (const id of removed) {
      if (blocked.has(id)) continue;
      try {
        discard(root, id);
        rmSync(join(root, REMOVED_DIR, id), { force: true });
      } catch (err) {
        onError(id, err);
        blocked.add(id);
      }
    }
    for (const id of idsIn(root, STAGED_DIR, onError) ?? []) {
      if (blocked.has(id)) continue;
      try {
        promote(root, id);
      } catch (err) {
        onError(id, err);
      }
    }
  }
  // A swap left undone may have its only working copy in the trash.
  if (failed) return;
  try {
    rmSync(join(root, TRASH_DIR), { recursive: true, force: true });
  } catch (err) {
    onError(TRASH_DIR, err);
  }
}
