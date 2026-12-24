// The Settings window builds its page on the first open and keeps it while closed.
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { build, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempDir } from './helpers';

const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'tests/virtual-settings-dialog.tsx').replaceAll('\\', '/');
const HARNESS = join(import.meta.dirname, 'sectionSplitHarness.ts').replaceAll('\\', '/');
const STATE = 'test:settings-dialog-state';
const ADAPTER = 'test:settings-dialog-adapter';
/** The window's surroundings: its open state, and two tabs whose bodies record when they are built and removed. */
const STATE_SOURCE = `
import { createSignal, onCleanup } from 'solid-js';
export const RULES_SECTION = 'rules', openRules = () => {}, Icon = () => null, SettingsTabIcon = () => null, WindowHeader = () => null;
export const FloatingWindow = (props) => props.children;
export const [settingsOpen, setSettingsOpen] = createSignal(false);
export const [settingsTab, setSettingsTab] = createSignal('stored');
export const [settingsSection, setSettingsSection] = createSignal(null);
export const lifetimes = [];
const tab = (id) => ({ id, label: id, body: () => {
  lifetimes.push('build ' + id);
  onCleanup(() => lifetimes.push('remove ' + id));
  return null;
} });
const tabs = [tab('first'), tab('stored')];
export const settingsTabs = () => tabs;
`;
/** The harness, with the one scroll method the window calls. */
const ADAPTER_SOURCE = `
export * from '${HARNESS}';
import { createElement as element } from '${HARNESS}';
export const createElement = (tag) => Object.assign(element(tag), { scrollTo() {} });
`;
const ENTRY_SOURCE = `
import { SettingsDialog } from '@/views/settings/SettingsDialog';
import { node, render } from '${HARNESS}';
import { lifetimes, setSettingsOpen, setSettingsSection } from '${STATE}';
export function mount() {
  lifetimes.length = 0;
  setSettingsOpen(false);
  return { lifetimes, open: setSettingsOpen, ask: setSettingsSection, dispose: render(() => <SettingsDialog />, node('root')) };
}
`;
const SOURCES: Record<string, string> = { [ENTRY]: ENTRY_SOURCE, [STATE]: STATE_SOURCE, [ADAPTER]: ADAPTER_SOURCE };

interface View { lifetimes: string[]; open(on: boolean): void; ask(section: string): void; dispose(): void }
let mount: () => View;
let view: View;

beforeAll(async () => {
  const output = tempDir();
  const fixture: Plugin = {
    name: 'settings-dialog-fixture',
    enforce: 'pre',
    resolveId: (id) => id === './tabs' ? STATE : id in SOURCES ? id : /virtual-settings-dialog\.tsx$/.test(id) ? ENTRY : undefined,
    load: (id) => SOURCES[id],
  };
  await build({
    root: ROOT, configFile: false, logLevel: 'silent',
    plugins: [fixture, solid({ hot: false, dev: false, solid: { generate: 'universal', moduleName: ADAPTER } })],
    resolve: { alias: [
      ...['@/state/ui', '@/ui/icons', '@/ui/FloatingWindow'].map((find) => ({ find, replacement: STATE })),
      { find: '@', replacement: join(ROOT, 'src/renderer/src') },
      { find: /^solid-js$/, replacement: join(ROOT, 'node_modules/solid-js/dist/solid.js') },
      { find: /^solid-js\/web$/, replacement: join(ROOT, 'node_modules/solid-js/web/dist/web.js') },
    ] },
    ssr: { noExternal: true },
    build: { ssr: ENTRY, outDir: output, rolldownOptions: { output: { entryFileNames: 'settingsDialog.mjs' } } },
  });
  ({ mount } = await import(pathToFileURL(join(output, 'settingsDialog.mjs')).href));
});

beforeEach(() => { view = mount(); });
afterEach(() => view.dispose());

it('builds no page until Settings is first opened, then keeps it while closed', () => {
  expect(view.lifetimes).toEqual([]);
  view.open(true);
  expect(view.lifetimes).toEqual(['build stored']);
  view.open(false);
  view.open(true);
  expect(view.lifetimes).toEqual(['build stored']);
});

it('builds only the page asked for when Settings first opens at a section', () => {
  view.ask('first');
  view.open(true);
  expect(view.lifetimes).toEqual(['build first']);
});
