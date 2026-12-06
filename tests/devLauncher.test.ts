// The Windows dev launcher's command, shared by the Start Menu link and the dev sign-in entry.
import { describe, expect, it } from 'vitest';
import { DEV_APP_NAME, devLaunchCommand, joinArgs } from '@shared/devLauncher.mjs';

const ROOT = 'E:\\Dev Projects\\ChattyPop';
const SYSTEM_ROOT = 'C:\\Windows';

describe('devLaunchCommand', () => {
  it('runs this checkout’s launcher under a headless console', () => {
    const c = devLaunchCommand(ROOT, SYSTEM_ROOT);
    expect(c.path).toBe('C:\\Windows\\System32\\conhost.exe');
    expect(c.script).toBe('E:\\Dev Projects\\ChattyPop\\scripts\\dev-launch.ps1');
    expect(c.args).toEqual(expect.arrayContaining(['--headless', '-File', c.script, '-Name', DEV_APP_NAME]));
    expect(c.args.slice(-3)).toEqual(['-RunArgs', 'dev', '-SingleInstance']);
  });

  it('passes app arguments through `pnpm dev`, comma-joined for dev-launch.ps1', () => {
    expect(devLaunchCommand(ROOT, SYSTEM_ROOT, ['--at-login']).args).toEqual(expect.arrayContaining(['-RunArgs', 'dev,--at-login']));
  });
});

describe('joinArgs', () => {
  it('quotes only arguments with spaces, backslashes or quotes, as Electron writes a login item', () => {
    expect(joinArgs(['--headless', 'E:\\Dev\\a.ps1', 'say "hi"'])).toBe('--headless "E:\\Dev\\a.ps1" "say \\"hi\\""');
  });

  it('measures the Run entry Electron 45 writes for the sign-in command', () => {
    const c = devLaunchCommand('E:\\Dev\\ChattyPop', SYSTEM_ROOT, ['--at-login']);
    expect(`"${c.path}" ${joinArgs(c.args)}`).toBe(
      '"C:\\Windows\\System32\\conhost.exe" --headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "E:\\Dev\\ChattyPop\\scripts\\dev-launch.ps1" -Name ChattyPop -RunArgs dev,--at-login -SingleInstance',
    );
  });
});
