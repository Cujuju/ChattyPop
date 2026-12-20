// Owns the window’s single plugin-list fetch. SDK activity/callability and host state re-exports share it through the API leaf.
import { containedRoot } from './containment';
import { api, windowAudience } from '@/api';
import { createMemo, createResource } from 'solid-js';
import { BUNDLED_PLUGINS, channelAudiences } from '@shared/bundledPlugins';
import type { PluginInfo } from '@shared/plugins';
import type { PluginDescriptor } from '@shared/bundledTypes';
import { onAppEvent } from './appEvents';
import { holdFirstPaint } from './firstPaint';
import type { WindowMember } from './clients';

const pending: PluginInfo[] = [];

/** Bundled plugins and those found in the plugins folder, with status and commands. */
const [list, { refetch }] = containedRoot(() => createResource(
  () => {
    const fetched = api.core.plugins();
    // The first paint hides an off plugin's panels, not shows them until the list arrives.
    holdFirstPaint(fetched);
    return fetched;
  },
  { initialValue: pending },
));
export const plugins = list;
/** Publish readiness with the committed list. An empty result is distinct from the pending fallback. */
export const pluginsLoaded = containedRoot(() => createMemo<boolean>((loaded) => loaded || (!list.error && list.latest !== pending), false));
onAppEvent('plugins-changed', () => void refetch());

/**
 * Whether bundled plugin `id` is on (Settings → Plugins). Until the plugin list arrives, whether this build includes it
 * (plugins start on), so its UI never appears late. Reactive.
 */
export const pluginActive = (id: string): boolean =>
  pluginsLoaded() ? plugins().some((p) => p.id === id && p.bundled && p.status === 'active') : BUNDLED_PLUGINS.some((p) => p.manifest.id === id);

/** Whether this window may make bundled plugin `id`'s core call `name`: it is on, and the call's audiences include this window. Reactive. */
export const pluginMayCall = (id: string, name: string): boolean => pluginActive(id) && channelAudiences(id, 'core', name).includes(windowAudience());

/** Whether this window may call `plugin`'s core `name` now (pluginMayCall), typed to the members windows may call. Reactive. */
export const callable = <D extends PluginDescriptor>(plugin: D, name: WindowMember<D>): boolean => pluginMayCall(plugin.manifest.id, name);
