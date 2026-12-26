import { afterEach, beforeAll, expect, it } from 'vitest';
import { buildContainment, CONTAINMENT_ADAPTER } from './containmentBuild';
import type { TestNode } from './sectionSplitHarness';

interface View {
  root: TestNode;
  refresh(): void;
  dispose(): void;
}
const nodes = (node: TestNode): TestNode[] => [node, ...node.children.flatMap(nodes)];
let mount: (bots: boolean) => View;
let view: View;

beforeAll(async () => {
  ({ mount } = await buildContainment<{ mount: typeof mount }>(`
    import { node, render } from '${CONTAINMENT_ADAPTER}';
    import { OpenRouterKeys } from '@/views/settings/OpenRouterKeys';
    import { BotCounts } from '@/views/settings/BotCounts';
    import { refetchProviderStatus } from '@/state/preferences';
    import { recover } from '@/state/countedBots';
    export function mount(bots) {
      const root = node('root');
      const dispose = render(() => bots ? <BotCounts /> : <OpenRouterKeys models={[]} />, root);
      return { root, dispose, refresh: bots ? recover : refetchProviderStatus };
    }
  `, {
    '@/api': `
      let reads = 0;
      export const api = { core: {
        openRouterKeys: async () => [{ id: 'one', label: 'Original', models: [], anyModel: ++reads > 1 }],
        openRouterBalances: async () => ({}),
      } };
    `,
    '@/state/preferences': `
      import { createSignal } from 'solid-js';
      export const [providerStatus, setStatus] = createSignal({});
      export const refetchProviderStatus = () => setStatus({});
    `,
    '@/state/countedBots': `
      import { createSignal } from 'solid-js';
      export const [countedBotsReady, setReady] = createSignal(false);
      export const countedBotsLoaded = Promise.reject(new Error('Offline'));
      countedBotsLoaded.catch(() => {});
      export const countedBots = () => countedBotsReady() ? ['bot'] : [];
      export const createArchivedBots = () => () => [{ id: 'bot', name: 'Bot', username: 'bot' }];
      export const setBotCounted = async () => {};
      export const recover = () => setReady(true);
    `,
    '@/state/dialogs': 'export const confirmDialog = async () => false;',
    '@/state/ui': 'export const inCompanion = false, onServerScreen = false, settingsSections = () => ({}), setSettingsSections = () => {};',
    '@/ui/SearchSelect': 'export const SearchSelect = () => null;',
  }));
});

afterEach(() => view?.dispose());
const field = (id: string) => nodes(view.root).find((n) => n.props.id === id)!;
const settled = () => new Promise((resolve) => setImmediate(resolve));

it('keeps the same edited name field while refreshed key routing reaches the switch', async () => {
  view = mount(false);
  await settled();
  const input = field('or-key-name-one');
  input.props.value = 'Unsaved';
  expect(field('or-key-any-one').props.checked).toBe(false);
  view.refresh();
  await settled();
  expect(field('or-key-name-one') === input).toBe(true);
  expect(input.props.value).toBe('Unsaved');
  expect(field('or-key-any-one').props.checked).toBe(true);
});

it('enables bot switches and clears the first failure when the setting recovers', async () => {
  view = mount(true);
  await settled();
  const toggle = field('count-bot-bot');
  const offline = () => nodes(view.root).some((node) => node.text === 'Offline');
  expect(toggle.props.disabled).toBe(true);
  expect(offline()).toBe(true);
  view.refresh();
  expect(toggle.props.disabled).toBe(false);
  expect(toggle.props.checked).toBe(true);
  expect(offline()).toBe(false);
});
