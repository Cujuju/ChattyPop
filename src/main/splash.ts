// The startup splash: the main window's skeleton (skeleton.ts), marking startup steps as they finish.
// It takes over from a dev launcher's splash (scripts/dev.mjs), which shows while the app builds.
import { join } from 'node:path';
import { app, ipcMain, type BrowserWindow, type WebPreferences } from 'electron';
import { MAIN_INVOKE } from '@shared/contract';
import { errorMessage } from '@shared/errors';
import { DEV_LAUNCH_ENV, SPLASH_SHOWN_MESSAGE, SPLASH_THEME_FILE, SPLASH_TIMELINE_FILE, type SplashSteps } from '@shared/splash.mjs';
import { diag } from './diagnostics';
import { coverWindow } from './skeleton';
import { driveSplash, readSplashTheme, readSplashTimeline, writeSplashTheme, writeSplashTimeline, type Splash } from './splashWindow.mjs';
import { profilePath } from './storageLocation';

/** out/main, beside out/renderer where the build puts the skeleton page. */
const here = import.meta.dirname;
const dev = (): boolean => !!process.env['ELECTRON_RENDERER_URL'];

/** In dev, the source page: the dev server may still be busy transforming the app when this loads. */
const skeletonPage = (): string => (dev() ? join(app.getAppPath(), 'src/renderer/skeleton.html') : join(here, '../renderer/skeleton.html'));

/** What the dev launcher (scripts/dev.mjs) passed: its start and the steps it finished, epoch ms. */
interface DevLaunch {
  start: number;
  done: SplashSteps;
}

function devLaunch(): DevLaunch | null {
  try {
    const v = JSON.parse(process.env[DEV_LAUNCH_ENV] ?? 'null') as Partial<DevLaunch> | null;
    return v && Number.isFinite(v.start) && v.done && typeof v.done === 'object' ? (v as DevLaunch) : null;
  } catch {
    return null;
  }
}

/** Tells a launcher that spawned the app (scripts/dev.mjs) to close its splash; once. */
let launcherReleased = false;
function releaseLauncherSplash(): void {
  if (launcherReleased) return;
  launcherReleased = true;
  process.send?.(SPLASH_SHOWN_MESSAGE);
}

/**
 * Covers `main` with its skeleton, wearing the theme the window last saved, and calls `reveal` once that is ready to be seen.
 * `webPreferences`: the main window's, whose preload the skeleton's window buttons call.
 */
export function startSplash(main: BrowserWindow, { reveal, startHidden, webPreferences }: { reveal: () => void; startHidden: boolean; webPreferences: WebPreferences | undefined }): Splash {
  // The main window saves the theme's splash tokens each time it wears a theme (state/desktop.ts).
  ipcMain.handle(MAIN_INVOKE.desktop.setSplashTheme, (e, theme: unknown) => {
    if (e.sender === main.webContents) writeSplashTheme(profilePath(SPLASH_THEME_FILE), theme);
  });
  // In dev the launcher built the app before starting it, and its start begins the launch; else this process's start does.
  const launch = dev() ? devLaunch() : null;
  const start = launch?.start ?? performance.timeOrigin;
  const timelineFile = profilePath(SPLASH_TIMELINE_FILE);
  const theme = readSplashTheme(profilePath(SPLASH_THEME_FILE));
  const splash = driveSplash(coverWindow(main, webPreferences, theme?.['--cp-ground']), {
    page: skeletonPage(),
    theme,
    dev: dev(),
    last: readSplashTimeline(timelineFile, dev())?.steps,
    start,
    // This process is up: the app step ends as its window opens.
    done: { ...(launch?.done ?? (dev() ? { compile: start, build: start } : {})), app: Date.now() },
  });
  // The next launch places its steps by this one. A dev start without the launcher has no build time to save.
  if (!dev() || launch) {
    void splash.complete
      .then((steps) => writeSplashTimeline(timelineFile, dev(), { steps }))
      .catch((err: unknown) => diag('splash-timeline-save-failed', { message: errorMessage(err) }));
  }
  void splash.shown.then(reveal);
  // A start hidden in the tray shows no window to wait for.
  if (startHidden) releaseLauncherSplash();
  main.once('show', releaseLauncherSplash);
  main.once('closed', releaseLauncherSplash);
  return splash;
}
