// The main window's skeleton (skeleton.html): its own page over the app's, so the window shows, moves, sizes and closes
// however long the app page takes to load or keeps its process busy.
import { WebContentsView, ipcMain, type BrowserWindow, type WebContents, type WebPreferences } from 'electron';
import { APP_RENDERED_CHANNEL } from '@shared/contract';
import { SKELETON_PAGE_ARG } from '@shared/splash.mjs';
import { guardNavigation } from './externalLinks';

/** Chromium's code for a load another navigation replaced. */
const ERR_ABORTED = -3;

/** The one colour form both CSS and Electron read alike; Electron paints white for one it can't parse. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * Covers `win` with a view until its page has rendered the app, or can't. Returns the view's contents, for the skeleton to load in.
 * `base`: the window's own preferences. `ground`: the theme's window colour, shown until the view's first frame.
 */
export function coverWindow(win: BrowserWindow, base: WebPreferences = {}, ground = ''): WebContents {
  const view = new WebContentsView({ webPreferences: { ...base, additionalArguments: [...(base.additionalArguments ?? []), SKELETON_PAGE_ARG] } });
  const wc = view.webContents;
  guardNavigation(wc, () => false);
  if (HEX_COLOR.test(ground)) view.setBackgroundColor(ground);
  const fit = (): void => {
    const [width, height] = win.getContentSize() as [number, number];
    view.setBounds({ x: 0, y: 0, width, height });
  };
  fit();
  win.contentView.addChildView(view);
  win.on('resize', fit);
  // A covered page counts as hidden: throttled, it would draw no frames and never report the app rendered.
  win.webContents.setBackgroundThrottling(false);

  let covering = true;
  const uncover = (): void => {
    if (!covering) return;
    covering = false;
    ipcMain.off(APP_RENDERED_CHANNEL, onRendered);
    if (!win.isDestroyed()) {
      win.off('resize', fit);
      win.contentView.removeChildView(view);
      win.webContents.setBackgroundThrottling(true);
      if (wc.isFocused()) win.webContents.focus();
    }
    // A removed view's page lives on until closed.
    wc.close();
  };
  const onRendered = (e: Electron.IpcMainEvent): void => {
    if (e.sender === win.webContents) uncover();
  };
  ipcMain.on(APP_RENDERED_CHANNEL, onRendered);
  // A page that failed says so itself; the skeleton would hide it. An aborted load is a reload's.
  win.webContents.on('did-fail-load', (_e, code, _reason, _url, mainFrame) => {
    if (mainFrame && code !== ERR_ABORTED) uncover();
  });
  win.webContents.on('render-process-gone', uncover);
  win.once('closed', uncover);
  return wc;
}
