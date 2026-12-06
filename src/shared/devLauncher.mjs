// The Windows dev launcher's command: scripts/dev-launch.ps1 runs `pnpm dev` under a headless console, with no window.
// Plain JS: the Start Menu link (scripts/dev-shortcut.mjs) and the dev sign-in entry (src/main/desktop.ts) both run it.
import { win32 } from 'node:path';

/** Names the launcher's lock and its Scheduled Task (`DevApp-<name>`), so every launch of one checkout focuses the running app. */
export const DEV_APP_NAME = 'ChattyPop';

/**
 * The launcher's executable and arguments, unquoted: Electron's login items quote each argument themselves.
 * `script` is this checkout's launcher. `appArgs` follow `pnpm dev`, which passes them to the app (scripts/dev.mjs).
 */
export function devLaunchCommand(root, systemRoot, appArgs = []) {
  const script = win32.join(root, 'scripts', 'dev-launch.ps1');
  return {
    path: win32.join(systemRoot, 'System32', 'conhost.exe'),
    script,
    args: [
      '--headless', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', script,
      '-Name', DEV_APP_NAME,
      // dev-launch.ps1 splits on commas.
      '-RunArgs', ['dev', ...appArgs].join(','),
      // Lets a launch raise an app hidden in the tray (e.g. started at sign-in) through its second-instance handler.
      '-SingleInstance',
    ],
  };
}

/** Arguments as one string, quoted as Electron writes a login item's: those with spaces, backslashes or quotes in double quotes. */
export function joinArgs(args) {
  return args.map((s) => (/[\s\\"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s)).join(' ');
}
