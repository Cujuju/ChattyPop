import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');
const app = 'ios/App/App';
const swift = read(`${app}/ShellLaunch.swift`);
const probe = swift.split('#"""')[1]!.split('"""#')[0]!;

/** Run the injected script with explicit parser, DOM and frame steps. */
function launch(hasRoot = true) {
  const messages: string[] = [];
  const frames: Array<() => void> = [];
  const listeners = new Map<string, () => void>();
  const events = {
    addEventListener: (event: string, fn: () => void) => listeners.set(event, fn),
    removeEventListener: (event: string) => listeners.delete(event),
  };
  const root = { textContent: '', getClientRects: () => [{}] };
  const document = {
    ...events, readyState: 'loading', getElementById: () => hasRoot ? root : null,
    body: { ...root, textContent: 'Reload' },
  };
  const window = { webkit: { messageHandlers: { shellLaunch: { postMessage: (state: string) => messages.push(state) } } } };
  runInNewContext(probe, {
    ...events, document, window,
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    MutationObserver: class {
      constructor(check: () => void) { listeners.set('mutation', check); }
      observe() {}
      disconnect() { listeners.delete('mutation'); }
    },
  });
  return {
    messages,
    parsed() { document.readyState = 'interactive'; listeners.get('readystatechange')?.(); },
    mount(text: string) { root.textContent = text; listeners.get('mutation')?.(); },
    fail() { (listeners.get('error') as ((event: object) => void) | undefined)?.({ target: window }); },
    frame() { frames.splice(0).forEach((fn) => fn()); },
  };
}

describe('iPhone launch', () => {
  it('uses the same centered app mark and size as the host splash', () => {
    const storyboard = read(`${app}/Base.lproj/LaunchScreen.storyboard`);
    const size = read('src/renderer/src/theme/splash.css').match(/--splash-icon-size: (\d+)px/)![1];
    expect(storyboard).toContain(`firstAttribute="width" constant="${size}"`);
    for (const axis of ['centerX', 'centerY']) expect(storyboard).toContain(`firstAttribute="${axis}"`);
    expect(read(`${app}/Assets.xcassets/Splash.imageset/icon.svg`)).toBe(read('build/icon.svg'));
    expect(read(`${app}/ShellLaunchCover.swift`)).toContain('UIStoryboard(name: "LaunchScreen"');
  });

  it('ignores recovery markup, waits through a paint, and disconnects after handoff', () => {
    const page = launch();
    page.parsed();
    page.frame();
    page.frame();
    expect(page.messages).toEqual([]);
    page.mount('Archive');
    page.frame();
    expect(page.messages).toEqual([]);
    page.frame();
    page.mount('Settings');
    page.frame();
    page.frame();
    expect(page.messages).toEqual(['painted']);
  });

  it('keeps recovery available after script failure or a transient mount', () => {
    const page = launch();
    page.parsed();
    page.mount('Archive');
    page.frame();
    page.mount('');
    page.frame();
    page.fail();
    expect(page.messages).toEqual(['failed']);
    page.mount('Error with retry');
    page.frame();
    page.frame();
    expect(page.messages).toEqual(['failed', 'painted']);
  });

  it('reveals standalone welcome, pairing and HTTP error documents without waiting for load', () => {
    const page = launch(false);
    page.parsed();
    page.frame();
    page.frame();
    expect(page.messages).toEqual(['painted']);
  });
});
