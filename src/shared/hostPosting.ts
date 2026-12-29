// The host draws the message box and posting actions; a plugin that unlocks posting only turns them on.
import type { PluginDescriptor } from './bundledTypes';
import { compareVersions } from './installedPlugins';
import { unlocksPosting } from './posting';
import type { SlotKind } from './slots';

/** The first SDK whose host draws posting itself. */
export const HOST_POSTING_SDK = '4.23.0';
/** The slots a posting plugin filled with that UI before it. */
const POSTING_SLOTS: readonly SlotKind[] = ['chatFooter', 'hoverActions', 'messageMenu', 'attachmentMenu'];

const without = <T extends object>(from: T): T => Object.fromEntries(Object.entries(from).filter(([kind]) => !(POSTING_SLOTS as readonly string[]).includes(kind))) as T;

/** `entry`, built with SDK `sdk`, less the posting UI an older unlocking plugin brought: drawn too, each would show twice. */
export function withoutOwnPostingUi<E extends { plugin: PluginDescriptor; contributions: object }>(sdk: string, entry: E): E {
  const { plugin } = entry;
  if (!unlocksPosting(plugin) || compareVersions(sdk, HOST_POSTING_SDK) >= 0) return entry;
  return { ...entry, plugin: { ...plugin, slots: without(plugin.slots ?? {}) }, contributions: without(entry.contributions) };
}
