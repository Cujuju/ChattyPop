// The main window's skeleton: over the window until its page has rendered the app or can't, and never past that.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_RENDERED_CHANNEL } from '@shared/contract';
import type { WindowControls } from '@shared/windowControls';

const electron = vi.hoisted(() => ({ ipc: undefined as unknown as EventEmitter, views: [] as { webContents: { close: () => void }; bounds: unknown }[] }));
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  electron.ipc = new Emitter();
  class WebContentsView {
    bounds: unknown;
    webContents = Object.assign(new Emitter(), { close: vi.fn(), isFocused: () => false, setWindowOpenHandler: () => undefined });
    constructor() {
      electron.views.push(this);
    }
    setBounds(bounds: unknown): void {
      this.bounds = bounds;
    }
  }
  return { ipcMain: electron.ipc, shell: {}, WebContentsView };
});
const { coverWindow } = await import('../src/main/skeleton');

const ERR_ABORTED = -3;
const ERR_CONNECTION_REFUSED = -102;

function coveredWindow() {
  const children = new Set<unknown>();
  let size = [800, 600];
  const webContents = Object.assign(new EventEmitter(), { focus: vi.fn(), setBackgroundThrottling: vi.fn() });
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    getContentSize: () => size,
    contentView: { addChildView: (v: unknown) => children.add(v), removeChildView: (v: unknown) => children.delete(v) },
  });
  coverWindow(win as unknown as Electron.BrowserWindow);
  const view = electron.views.at(-1)!;
  return { win, webContents, view, covered: () => children.has(view), resize: (w: number, h: number) => { size = [w, h]; win.emit('resize'); } };
}

beforeEach(() => void electron.ipc.removeAllListeners());

describe('the main window skeleton', () => {
  it('fills the window and follows its size', () => {
    const w = coveredWindow();
    expect(w.view.bounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    w.resize(1200, 700);
    expect(w.view.bounds).toEqual({ x: 0, y: 0, width: 1200, height: 700 });
  });

  it("lifts once the window's own page has rendered the app, and its page closes", () => {
    const w = coveredWindow();
    electron.ipc.emit(APP_RENDERED_CHANNEL, { sender: {} }); // a panel window's page
    expect(w.covered()).toBe(true);
    electron.ipc.emit(APP_RENDERED_CHANNEL, { sender: w.webContents });
    expect(w.covered()).toBe(false);
    expect(w.view.webContents.close).toHaveBeenCalledOnce();
  });

  it('keeps the covered page drawing, or it could never report the app rendered', () => {
    const { webContents } = coveredWindow();
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    electron.ipc.emit(APP_RENDERED_CHANNEL, { sender: webContents });
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  });

  it('stays through a reload mid-start', () => {
    const w = coveredWindow();
    w.webContents.emit('did-fail-load', {}, ERR_ABORTED, '', '', true);
    expect(w.covered()).toBe(true);
  });

  it.each([
    ['a failed load', 'did-fail-load', [{}, ERR_CONNECTION_REFUSED, '', '', true]],
    ['a crashed page', 'render-process-gone', []],
  ])('never hides %s', (_what, event, args) => {
    const w = coveredWindow();
    w.webContents.emit(event, ...args);
    expect(w.covered()).toBe(false);
  });

  it('closes its page with the window', () => {
    const w = coveredWindow();
    w.win.emit('closed');
    expect(w.view.webContents.close).toHaveBeenCalledOnce();
  });

  it("has the window's buttons", () => {
    const page = readFileSync(join(import.meta.dirname, '../src/renderer/skeleton.html'), 'utf8');
    const buttons: (keyof WindowControls)[] = ['minimize', 'toggleMaximize', 'close'];
    expect([...page.matchAll(/data-window-control="(\w+)"/g)].map((m) => m[1])).toEqual(buttons);
  });
});
