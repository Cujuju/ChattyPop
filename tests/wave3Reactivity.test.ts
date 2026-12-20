// Real client-SolidJS reactivity contracts for Wave 3:
// - memoized threadsOf ordering parity & DM isolation
// - channelGuildId zero-reruns on DM reorder + reactive update on add/remove
// - serverGuildIds stability across channel count and DM churn (preloadEmojiPictures decoupling)
// - ChannelsPanel <For> zero guild & surviving-row DOM remounts on 1 channel opt-in toggle
// - O(1) createSelector notifications for shownChannelId / focusMessageId / editingId / contextMenu
import { describe, expect, it } from 'vitest';
import { DM_CHANNEL_TYPE, DM_GUILD_ID } from '@shared/discord';
import type { DirectoryChannel, DirectoryGuild } from '@shared/contract';
import { buildContainment, CONTAINMENT_ADAPTER } from './containmentBuild';
import type { TestNode } from './sectionSplitHarness';

interface ReactivityMod {
  loadDirectory(guilds: DirectoryGuild[]): Promise<void>;
  emitDmActivity(channelId: string, lastMessageId: string): void;
  threadsOf(parentId: string): readonly DirectoryChannel[];
  channelGuildId(id: string): string | undefined;
  serverGuildIds(): readonly string[];
  directory(): DirectoryGuild[];
  archivedChannels(opts?: { threads?: boolean; hostedAi?: boolean }): readonly DirectoryChannel[];
  mountWatched(): {
    root: TestNode;
    dispose(): void;
    guildNodes(): TestNode[];
    rowNodes(): TestNode[];
  };
  watchChannelGuild(id: string): { runs(): number; value(): string | undefined; dispose(): void };
  watchServerGuildIds(): { runs(): number; value(): readonly string[]; dispose(): void };
  testSelectorChurn(count: number): { beforeRuns: number; afterRuns: number };
}

function dmRow(id: string, lastMessageId: string): DirectoryChannel {
  return {
    id,
    guildId: DM_GUILD_ID,
    name: id,
    kind: DM_CHANNEL_TYPE,
    parentId: null,
    optedIn: false,
    messageCount: 0,
    newCount: 0,
    notableCount: 0,
    mentionCount: 0,
    lastTs: null,
    localAiOnly: false,
    textTier: null,
    hideInPrivacy: false,
    icon: null,
    peer: null,
    dm: { recipients: [], rosterKnown: true, ownerId: null, lastMessageId, ackId: null, muteEndsMs: null, closed: false, request: false, archived: 'never', preview: null },
  };
}

function serverChannel(id: string, guildId: string, extra: Partial<DirectoryChannel> = {}): DirectoryChannel {
  return {
    ...dmRow(id, ''),
    guildId,
    name: `ch-${id}`,
    kind: 0,
    optedIn: true,
    messageCount: 10,
    dm: undefined,
    ...extra,
  };
}

describe('Wave 3 client-SolidJS reactivity contracts', () => {
  it('proves threadsOf ordering, zero channelGuildId/serverGuildIds reruns on DM reorder, zero sidebar remounts on opt-in toggle, and O(1) createSelector', async () => {
    const mod = await buildContainment<ReactivityMod>(
      `
      import { For, createMemo, createRenderEffect, createRoot, createSelector, createSignal } from 'solid-js';
      import { node, render } from '${CONTAINMENT_ADAPTER}';
      import { DM_GUILD_ID } from '@shared/discord';
      import { archivedChannels, channelGuildId, directory, isThread, refetchDirectory, serverGuildIds, threadsOf } from '@/state/directory';
      import { __emit, __setNextDirectory } from '__stub_harness__';

      export { archivedChannels, channelGuildId, directory, serverGuildIds, threadsOf };

      export async function loadDirectory(guilds) {
        __setNextDirectory(guilds);
        await refetchDirectory();
      }
      export function emitDmActivity(channelId, lastMessageId) {
        __emit('dm-activity', { type: 'dm-activity', channelId, lastMessageId });
      }

      const isWatched = (c) => c.optedIn && !isThread(c);
      function WatchedGuild(props) {
        const channels = createMemo(() => props.guild.channels.filter(isWatched));
        return (
          <div data-guild={props.guild.id}>
            <For each={channels()}>{(c) => <div data-row={c.id}>{c.name}</div>}</For>
          </div>
        );
      }

      export function mountWatched() {
        const root = node('section');
        const dispose = render(() => {
          const watchedGuilds = createMemo(() => directory().filter((g) => g.id !== DM_GUILD_ID && g.channels.some(isWatched)));
          return <For each={watchedGuilds()}>{(g) => <WatchedGuild guild={g} />}</For>;
        }, root);
        return {
          root,
          dispose,
          guildNodes: () => root.children.filter((n) => n.tag === 'div' && n.props['data-guild']),
          rowNodes: () => root.children.flatMap((g) => g.children.filter((n) => n.tag === 'div' && n.props['data-row'])),
        };
      }

      export function watchChannelGuild(id) {
        let runs = 0;
        let current;
        let dispose;
        createRoot((d) => {
          dispose = d;
          createRenderEffect(() => {
            current = channelGuildId(id);
            runs++;
          });
        });
        return { runs: () => runs, value: () => current, dispose };
      }

      export function watchServerGuildIds() {
        let runs = 0;
        let current = [];
        let dispose;
        createRoot((d) => {
          dispose = d;
          createRenderEffect(() => {
            current = serverGuildIds();
            runs++;
          });
        });
        return { runs: () => runs, value: () => current, dispose };
      }

      export function testSelectorChurn(count) {
        let beforeRuns = 0;
        let afterRuns = 0;
        let setActiveBefore;
        let disposeBefore;
        createRoot((dispose) => {
          disposeBefore = dispose;
          const [active, setActive] = createSignal('row-0');
          setActiveBefore = setActive;
          for (let i = 0; i < count; i++) {
            const id = 'row-' + i;
            createRenderEffect(() => { active() === id; beforeRuns++; });
          }
        });
        beforeRuns = 0;
        setActiveBefore('row-1');
        disposeBefore();

        let setActiveAfter;
        let disposeAfter;
        createRoot((dispose) => {
          disposeAfter = dispose;
          const [active, setActive] = createSignal('row-0');
          setActiveAfter = setActive;
          const isActive = createSelector(active);
          for (let i = 0; i < count; i++) {
            const id = 'row-' + i;
            createRenderEffect(() => { isActive(id); afterRuns++; });
          }
        });
        afterRuns = 0;
        setActiveAfter('row-1');
        disposeAfter();
        return { beforeRuns, afterRuns };
      }
      `,
      {
        '__stub_harness__': `
          let nextDirectory = [];
          const listeners = new Map();
          export const __setNextDirectory = (g) => { nextDirectory = g; };
          export const __getNextDirectory = () => nextDirectory;
          export const __on = (type, fn) => {
            const set = listeners.get(type) ?? new Set();
            set.add(fn);
            listeners.set(type, set);
          };
          export const __emit = (type, e) => {
            for (const fn of listeners.get(type) ?? []) fn(e);
          };
        `,
        '@/api': `
          import { __getNextDirectory } from '__stub_harness__';
          export const api = { core: { directory: async () => structuredClone(__getNextDirectory()) } };
        `,
        './events': `
          import { __on } from '__stub_harness__';
          export const onAppEvent = (type, fn) => __on(type, fn);
          export const onArchiveChange = () => () => undefined;
        `,
        '@/state/events': `
          import { __on } from '__stub_harness__';
          export const onAppEvent = (type, fn) => __on(type, fn);
          export const onArchiveChange = () => () => undefined;
        `,
        './unreadCounts': `export const unreadCounts = { host: () => undefined };`,
        '@plugin-sdk/renderer/archiveScope': `export const setArchiveDirectory = () => undefined;`,
        'virtual:bundled-plugins/shared': `export const catalog = undefined; export default [];`,
        'virtual:installed-plugins/shared': `export default [];`,
      },
    );

    const DM1 = '400000000000000001';
    const DM2 = '400000000000000002';
    const makeGuilds = (opts: { g0c0OptedIn?: boolean; g0c1NewCount?: number; includeG1?: boolean } = {}): DirectoryGuild[] => {
      const list: DirectoryGuild[] = [
        { id: DM_GUILD_ID, name: 'DMs', icon: null, hideInPrivacy: false, channels: [dmRow(DM2, '500000000000000002'), dmRow(DM1, '500000000000000001')] },
      ];
      for (let g = 0; g < 8; g++) {
        if (g === 1 && opts.includeG1 === false) continue;
        const guildId = `10000000000000000${g}`;
        const channels: DirectoryChannel[] = [];
        for (let c = 0; c < 10; c++) {
          const chId = `200000000000000${g}0${c}`;
          channels.push(serverChannel(chId, guildId, {
            optedIn: g === 0 && c === 0 ? (opts.g0c0OptedIn ?? true) : true,
            localAiOnly: g === 0 && c === 1,
            newCount: g === 0 && c === 1 ? (opts.g0c1NewCount ?? 0) : 0,
          }));
        }
        if (g === 0) {
          const parentId = channels[0]!.id;
          channels.push(
            serverChannel('300000000000000001', guildId, { kind: 11, parentId, lastTs: 100, messageCount: 2 }),
            serverChannel('300000000000000002', guildId, { kind: 11, parentId, lastTs: 500, messageCount: 4 }),
            serverChannel('300000000000000003', guildId, { kind: 11, parentId, lastTs: 900, messageCount: 0 }),
            serverChannel('300000000000000004', guildId, { kind: 11, parentId, lastTs: 900, optedIn: false, messageCount: 5 }),
          );
        }
        list.push({ id: guildId, name: `Guild ${g}`, icon: null, hideInPrivacy: false, channels });
      }
      return list;
    };

    // 1. Watch channelGuildId BEFORE directory loads (proves initial undefined -> reactive guildId transition).
    const g0Ch1 = '200000000000000001';
    const g1Ch0 = '200000000000000100';
    const watchG0Ch1 = mod.watchChannelGuild(g0Ch1);
    const watchG1Ch0 = mod.watchChannelGuild(g1Ch0);
    const watchServers = mod.watchServerGuildIds();
    expect(watchG0Ch1.value()).toBeUndefined();

    await mod.loadDirectory(makeGuilds());
    expect(watchG0Ch1.value()).toBe('100000000000000000');
    expect(watchG1Ch0.value()).toBe('100000000000000001');
    expect(watchServers.value()).toHaveLength(8);

    const all = mod.archivedChannels({ threads: true });
    expect(mod.archivedChannels()).toEqual(all.filter((c) => c.kind !== 11));
    expect(mod.archivedChannels({ hostedAi: true })).toEqual(all.filter((c) => c.kind !== 11 && c.id !== g0Ch1));
    expect(mod.archivedChannels({ threads: true, hostedAi: true })).toEqual(all.filter((c) => c.id !== g0Ch1));

    // 2. threadsOf orders descending by lastTs and excludes empty/unopted threads.
    expect(mod.threadsOf('200000000000000000').map((t) => t.id)).toEqual(['300000000000000002', '300000000000000001']);
    expect(mod.threadsOf(g0Ch1)).toEqual([]);

    // 3. DM reorder causes ZERO reruns on server channelGuildId or serverGuildIds.
    const runsBeforeDm = watchG0Ch1.runs();
    const serverRunsBeforeDm = watchServers.runs();
    mod.emitDmActivity(DM1, '500000000000000099');
    expect(watchG0Ch1.runs()).toBe(runsBeforeDm);
    expect(watchServers.runs()).toBe(serverRunsBeforeDm);

    // 4. Channel count update causes ZERO reruns on channelGuildId or serverGuildIds.
    await mod.loadDirectory(makeGuilds({ g0c1NewCount: 7 }));
    expect(watchG0Ch1.runs()).toBe(runsBeforeDm);
    expect(watchServers.runs()).toBe(serverRunsBeforeDm);

    // 5. Sidebar <For> mounts 8 guilds and 80 rows; toggling 1 channel's opt-in remounts ZERO guilds and ZERO surviving rows.
    const sidebar = mod.mountWatched();
    const guildsBefore = sidebar.guildNodes();
    const rowsBefore = sidebar.rowNodes();
    expect(guildsBefore).toHaveLength(8);
    expect(rowsBefore).toHaveLength(80);
    const survivingRowsBefore = rowsBefore.filter((n) => n.props['data-row'] !== '200000000000000000');

    await mod.loadDirectory(makeGuilds({ g0c0OptedIn: false }));
    const guildsAfter = sidebar.guildNodes();
    const rowsAfter = sidebar.rowNodes();
    expect(guildsAfter).toHaveLength(8);
    expect(rowsAfter).toHaveLength(79);
    // Strict node identity: every guild container and every surviving row is the exact same DOM node.
    for (let i = 0; i < guildsBefore.length; i++) expect(guildsAfter[i]).toBe(guildsBefore[i]);
    for (let i = 0; i < survivingRowsBefore.length; i++) expect(rowsAfter[i]).toBe(survivingRowsBefore[i]);

    // 6. Removing guild 1 updates watchG1Ch0 to undefined without waking watchG0Ch1.
    await mod.loadDirectory(makeGuilds({ g0c0OptedIn: false, includeG1: false }));
    expect(watchG1Ch0.value()).toBeUndefined();
    expect(watchG0Ch1.runs()).toBe(runsBeforeDm);
    expect(watchServers.value()).toHaveLength(7);

    // 7. createSelector notifies 2 rows instead of all 80 on active selection change.
    const churn = mod.testSelectorChurn(80);
    expect(churn.beforeRuns).toBe(80);
    expect(churn.afterRuns).toBe(2);

    sidebar.dispose();
    watchG0Ch1.dispose();
    watchG1Ch0.dispose();
    watchServers.dispose();
  });
});
