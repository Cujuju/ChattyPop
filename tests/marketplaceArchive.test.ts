// extractTarGz against real tar archives: plain files unpack; links and escaping paths are refused.
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WriteEntry, create } from 'tar';
import { extractTarGz } from '../src/main/marketplace/archive';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-archive-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A .tar.gz of in-memory entries; `preservePaths` keeps `..` and absolute paths as written. */
async function archiveOf(entries: WriteEntry[]): Promise<string> {
  const file = join(tempDir(), 'plugin.tar.gz');
  await create({ gzip: true, file, preservePaths: true }, entries);
  return file;
}

const file = (path: string, text: string): WriteEntry => new WriteEntry({ path }, new TextEncoder().encode(text));

describe('extractTarGz', () => {
  it('unpacks plain files and folders', async () => {
    const archive = await archiveOf([new WriteEntry({ path: 'node/', type: 'Directory' }), file('plugin.json', '{"id":"probe"}'), file('node/index.js', 'export {}')]);
    const dir = join(tempDir(), 'out');
    await extractTarGz(archive, dir);
    expect(readFileSync(join(dir, 'plugin.json'), 'utf8')).toBe('{"id":"probe"}');
    expect(readFileSync(join(dir, 'node', 'index.js'), 'utf8')).toBe('export {}');
  });

  it('refuses a symbolic link and writes nothing after it', async () => {
    const archive = await archiveOf([new WriteEntry({ path: 'link', type: 'SymbolicLink', linkpath: '../outside' }), file('after.txt', 'x')]);
    const dir = join(tempDir(), 'out');
    await expect(extractTarGz(archive, dir)).rejects.toThrow('The archive holds a SymbolicLink (link), which is refused.');
    expect(lstatSync(join(dir, 'link'), { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(dir, 'after.txt'))).toBe(false);
  });

  it('refuses an entry whose path leaves the folder', async () => {
    const root = tempDir();
    const archive = await archiveOf([file('../escaped.txt', 'x')]);
    const dir = join(root, 'out');
    await expect(extractTarGz(archive, dir)).rejects.toThrow('The archive holds a path outside the folder (../escaped.txt), which is refused.');
    expect(existsSync(join(root, 'escaped.txt'))).toBe(false);
  });
});
