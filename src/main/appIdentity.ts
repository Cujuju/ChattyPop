// What the app says about itself: its version to Electron, and to every site (Discord above all) only the bundled Chromium's user agent.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

declare global {
  namespace Electron {
    interface App {
      /** Internal: Electron's own dev loader (default_app) sets the version from package.json this way. */
      setVersion(version: string): void;
    }
  }
}

/** The span Electron widens with `<app name>/<version>` and `Electron/<version>` tokens. */
const PRODUCT_SPAN = /\(KHTML, like Gecko\) .* Safari\//;

/** Chromium's reduced user agent: no app or Electron tokens, Chrome version frozen to `<major>.0.0.0` as the browser sends it. */
export function browserUserAgent(electronUa: string, chromeVersion: string): string {
  if (!PRODUCT_SPAN.test(electronUa)) throw new Error(`Unrecognized user agent; refusing to send it: ${electronUa}`);
  const major = chromeVersion.split('.')[0];
  return electronUa.replace(PRODUCT_SPAN, `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/`);
}

/** Call before any session or window exists: a session takes the fallback user agent when it is created. */
export function applyAppIdentity(): void {
  // Dev loads package.json, which has no version; packaged builds carry it (electron-builder.ts).
  if (!app.isPackaged) app.setVersion(__APP_VERSION__);
  app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);
}

/** Overrides unpackaged dev CDP port: unset/blank/'0' = ephemeral, 1..65535 = fixed, 'off'|'false'|'disabled'|'none' or invalid = disabled. */
export const DEV_CDP_PORT_ENV = 'CHATTYPOP_CDP_PORT';

const DEV_RENDERER_URL_ENV = 'ELECTRON_RENDERER_URL';
const DEVTOOLS_ACTIVE_PORT_FILE = 'DevToolsActivePort';
const CDP_LOOPBACK_HOST = '127.0.0.1';
const CDP_PORT_SWITCH = 'remote-debugging-port';
const CDP_ADDRESS_SWITCH = 'remote-debugging-address';
const CDP_PORT_FLAG = `--${CDP_PORT_SWITCH}`;
/** Port 0 tells Chromium to pick a free loopback port and record it in `<userData>/DevToolsActivePort`. */
const CDP_EPHEMERAL_PORT = 0;
const CDP_PORT_MAX = 65535;
const DECIMAL_UINT = /^(?:0|[1-9]\d*)$/;
const CDP_DISABLE_VALUES = new Set(['off', 'false', 'disabled', 'none']);

/** Parses CHATTYPOP_CDP_PORT into a port number (0 = ephemeral, 1..65535 = fixed) or null when disabled or invalid. */
export function resolveDevCdpPort(raw: string | undefined): number | null {
  const value = raw?.trim() ?? '';
  if (!value || value === String(CDP_EPHEMERAL_PORT)) return CDP_EPHEMERAL_PORT;
  if (CDP_DISABLE_VALUES.has(value.toLowerCase())) return null;
  if (!DECIMAL_UINT.test(value)) return null;
  const port = Number(value);
  return port <= CDP_PORT_MAX ? port : null;
}

function hasRemoteDebuggingPortArg(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (arg === '--') break;
    if (arg === CDP_PORT_FLAG || arg.startsWith(`${CDP_PORT_FLAG}=`)) return true;
  }
  return false;
}

export interface DevCdpTarget {
  isPackaged: boolean;
  getPath(name: 'userData'): string;
  commandLine: Pick<Electron.CommandLine, 'hasSwitch' | 'appendSwitch'>;
}

/** Removes any stale DevToolsActivePort left by a prior run before Chromium decides whether to start CDP. */
function clearStaleDevToolsActivePort(target: DevCdpTarget): void {
  try {
    rmSync(join(target.getPath('userData'), DEVTOOLS_ACTIVE_PORT_FILE), { force: true });
  } catch {
    // Best-effort cleanup; never block startup on a locked or unwritable profile file.
  }
}

/** Strips CDP switches before quitting a secondary instance so it cannot overwrite the primary profile's DevToolsActivePort. */
export function stripDevCdpSwitches(commandLine: Pick<Electron.CommandLine, 'removeSwitch'> = app.commandLine): void {
  commandLine.removeSwitch(CDP_PORT_SWITCH);
  commandLine.removeSwitch(CDP_ADDRESS_SWITCH);
}

/** Enables loopback-only dev CDP before app 'ready'; backs off when packaged, non-dev, explicitly passed on CLI, or disabled via env. */
export function applyDevCdp(
  target: DevCdpTarget = app,
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | null {
  if (target.isPackaged) return null;
  clearStaleDevToolsActivePort(target);
  if (target.commandLine.hasSwitch(CDP_PORT_SWITCH) || hasRemoteDebuggingPortArg(argv)) return null;
  if (!env[DEV_RENDERER_URL_ENV]?.trim()) return null;
  const port = resolveDevCdpPort(env[DEV_CDP_PORT_ENV]);
  if (port === null) return null;
  target.commandLine.appendSwitch(CDP_ADDRESS_SWITCH, CDP_LOOPBACK_HOST);
  target.commandLine.appendSwitch(CDP_PORT_SWITCH, String(port));
  return port;
}
