// What a window shows once the core process has ended: the real status bar over the real status store.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { HEADER_STUBS } from './containedViewsFixture';
import { CONTAINMENT_ADAPTER, buildContainment } from './containmentBuild';
import type { TestNode } from './sectionSplitHarness';

/** The windows get it inside Electron's own words about the call. */
const EXIT = 'core exited with code 1';
/** The status bar's other stores, idle: only the archive's own status is under test. */
const IDLE_STORES = {
  '@/plugins/slots': `export const statusBarItems = (host) => host;`,
  '@/state/directory': `export const archivedChannels = () => [], channelLabel = () => '', syncProgress = {};`,
  '@/state/jevSpend': `export const jevSpend = () => null, jevUseRecent = () => null, jevUseToday = () => null;`,
  '@/state/clock': `export const now = () => 0;`,
  '@/state/leaderRules': `export const keyLabel = () => '';`,
  '@/state/shortcuts': `export const leaderArmed = () => false, leaderKey = () => '', shortcutHints = () => [];`,
  '@/state/statusBar': `export const ageLabel = () => '', captureOn = () => true, latestMessageTs = () => null;`,
  './syncState': `export const captureDot = () => 'on', captureTitle = () => '';`,
  './StatusBar.module.css': `export default {};`,
  '@/api': `
    let ended = null, listener = () => {};
    export const end = (message) => { ended = new Error(\`Error invoking remote method 'core:invoke': Error: \${message}\`); listener({ type: 'status-changed' }); };
    export const api = {
      core: { status: async () => { if (ended) throw ended; return { totalBytes: 1024, dbBytes: 1024, mediaBytes: 0 }; } },
      onEvent: (l) => { listener = l; return () => {}; },
    };
  `,
};
const SOURCE = `
import { StatusBarPanel } from '@/panels/status-bar';
import { node, render } from '${CONTAINMENT_ADAPTER}';
import { Contained } from '@/ui/contained';
export { end } from '@/api';
export const mount = () => {
  const root = node('root');
  return { root, dispose: render(() => <Contained name="Status" shows="line"><StatusBarPanel /></Contained>, root) };
};
`;
interface Client {
  end(message: string): void;
  mount(): { root: TestNode; dispose(): void };
}

let client: Client;
beforeAll(async () => {
  Object.assign(globalThis, { __APP_VERSION__: 'test', reportError: () => undefined });
  client = await buildContainment<Client>(SOURCE, { ...HEADER_STUBS, ...IDLE_STORES });
});
afterAll(() => {
  for (const name of ['__APP_VERSION__', 'reportError']) Reflect.deleteProperty(globalThis, name);
});

const text = (n: TestNode): string => n.text + n.children.map(text).join('');
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

it("says the archive is unavailable and why, and keeps the bar's other items", async () => {
  const { root, dispose } = client.mount();
  await settled();
  expect(text(root)).toContain('disk');
  client.end(EXIT);
  await settled();
  expect(text(root)).toContain(`Archive unavailable: ${EXIT}`);
  expect(text(root)).toContain('capture on');
  expect(text(root)).toContain('restart');
  dispose();
});
