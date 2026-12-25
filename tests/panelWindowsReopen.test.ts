import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from './helpers';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, on: () => undefined }, BrowserWindow: class {}, screen: {} }));
vi.mock('../src/main/nativeWindowAddon', () => ({ readScreenRect: () => null, applyScreenRect: () => false }));

const { PanelWindows } = await import('../src/main/panelWindows');

/** The main window, as far as reopening panels reads it. */
function mainWindow() {
  let visible = false;
  const win = Object.assign(new EventEmitter(), { isVisible: () => visible, isDestroyed: () => false });
  return { win: win as unknown as Electron.BrowserWindow, show: () => { visible = true; win.emit('show'); }, hide: () => { visible = false; } };
}

/** Panel windows with `feed` open last time; `started` ends startup, `opened` lists the panels shown. */
function panels(main: ReturnType<typeof mainWindow>) {
  let finish = (): void => undefined;
  const opened: string[] = [];
  const windows = new PanelWindows(main.win, () => undefined, {}, new Promise<void>((resolve) => (finish = resolve)));
  windows.show = (id) => void opened.push(id);
  return { opened, started: async () => { finish(); await new Promise((r) => setImmediate(r)); } };
}

beforeEach(() => {
  env.userData = tempDir();
  writeFileSync(join(env.userData, 'panel-windows-open.json'), '["feed"]');
});

describe('panel windows open last time', () => {
  it('reopen once startup is done', async () => {
    const main = mainWindow();
    const { opened, started } = panels(main);
    main.show();
    expect(opened).toEqual([]);
    await started();
    expect(opened).toEqual(['feed']);
  });

  it('wait for the main window when it went to the tray during startup', async () => {
    const main = mainWindow();
    const { opened, started } = panels(main);
    main.show();
    main.hide();
    await started();
    expect(opened).toEqual([]);
    main.show();
    expect(opened).toEqual(['feed']);
  });
});
