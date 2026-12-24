// A packaged app on macOS or Linux takes the owner's shell PATH, so the tools it runs are found.
import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from './helpers';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '' } }));
vi.mock('../src/main/diagnostics', () => ({ diag: () => undefined }));

const { applyShellPath, commonToolDirs, mergedPath, pathFromShellOutput } = await import('../src/main/shellPath');

const MARK = '__CHATTYPOP_PATH__';
const path = (...dirs: string[]): string => dirs.join(delimiter);

describe('shell PATH (main)', () => {
  it('reads the PATH between the marks, past what startup files print', () => {
    expect(pathFromShellOutput(`motd\n${MARK}\n/a/bin:/b/bin\n${MARK}\nbye\n`)).toBe('/a/bin:/b/bin');
    expect(pathFromShellOutput('no marks here')).toBeNull();
    expect(pathFromShellOutput(`${MARK}\n\n${MARK}\n`)).toBeNull();
  });

  it('puts the shell’s folders first, then the app’s own, then the fallback, each once', () => {
    expect(mergedPath(path('/usr/bin', '/bin'), path('/opt/tools/bin', '/usr/bin'), ['/usr/local/bin', '/bin'])).toBe(
      path('/opt/tools/bin', '/usr/bin', '/bin', '/usr/local/bin'),
    );
  });

  it('keeps the app’s PATH and the fallback when the shell can’t say', () => {
    expect(mergedPath(path('/usr/bin'), null, ['/usr/local/bin'])).toBe(path('/usr/bin', '/usr/local/bin'));
  });

  it('drops relative and empty entries, which would search the working folder', () => {
    expect(mergedPath(path('', '.', '/usr/bin'), path('bin', '/opt/bin'), [])).toBe(path('/opt/bin', '/usr/bin'));
  });

  it('names Homebrew, /usr/local and the per-user folder as the fallback', () => {
    expect(commonToolDirs('/Users/x')).toEqual(['/opt/homebrew/bin', '/usr/local/bin', '/Users/x/.local/bin']);
  });
});

/** Longer than the start waits for a shell (3 s), and short enough for a test whose shell isn't stopped to finish. */
const SHELL_BUSY_S = 5;

describe.skipIf(process.platform === 'win32')('a packaged start with a slow login shell', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Starts with bash as the account's shell and `profile` as its startup file; returns the account's home folder. */
  function start(profile: string): string {
    const home = tempDir();
    writeFileSync(join(home, '.bash_profile'), profile);
    vi.stubEnv('HOME', home);
    vi.stubEnv('SHELL', '/bin/bash');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    applyShellPath();
    return home;
  }

  it('goes on without the shell once its time is up', () => {
    const home = start(`sleep ${SHELL_BUSY_S}\ntouch "$HOME/finished"\n`);
    expect(existsSync(join(home, 'finished'))).toBe(false);
    expect(process.env['PATH']!.split(delimiter).slice(0, 2)).toEqual(['/usr/bin', '/bin']);
  });

  it('takes the PATH a shell printed before a job it left running held the start', () => {
    start(`export PATH="/owner/tools/bin:$PATH"\nsleep ${SHELL_BUSY_S} &\n`);
    expect(process.env['PATH']!.split(delimiter)[0]).toBe('/owner/tools/bin');
  });
});
