// Host OS version forwarded from main to preload so renderer caches invalidate across OS updates even when Chromium freezes UA OS tokens.

export const SYSTEM_VERSION_ARG = '--cp-os-version=';
export const SYSTEM_VERSION_GLOBAL = 'chattypopOsVersion';

/** Preload argument carrying `version`; empty when unavailable. */
export const systemVersionArgs = (version: string | undefined): string[] =>
  version ? [`${SYSTEM_VERSION_ARG}${version}`] : [];

/** Host OS version parsed from preload arguments, or null when absent. */
export const systemVersionFromArgs = (argv: readonly string[]): string | null => {
  const arg = argv.find((a) => a.startsWith(SYSTEM_VERSION_ARG));
  return arg ? arg.slice(SYSTEM_VERSION_ARG.length) || null : null;
};

/** Host OS version exposed on the page, or '' outside Electron windows. */
export function systemVersion(scope: object = globalThis): string {
  const value = (scope as { [SYSTEM_VERSION_GLOBAL]?: unknown })[SYSTEM_VERSION_GLOBAL];
  return typeof value === 'string' ? value : '';
}
