// Renderer UI state, windows and context menus.
import { api } from '@/api';
import type { MenuGroup } from '../ui/menuTypes';
export type { MenuItem, MenuGroup, MenuRun } from '../ui/menuTypes';
export type { IconName } from '../ui/iconNames';
import { containedRoot } from '@plugin-sdk/renderer/containment';
import { createSelector, createSignal } from 'solid-js';
import type { ArchiveMessage } from '@shared/contract';
import type { LayoutPanelId } from '@/layout/types';
import { bundledPanels } from '@shared/bundledPlugins';
import { raiseWindow } from './windows';
import { createSetting } from '@plugin-sdk/renderer/settings';
import { SETTINGS_KEYS } from '@shared/settings';
import { recordOf, textOrNull } from '@shared/normalize';

/** The panel this window shows on its own (a panel window), or null in the main window. */
export const PANEL_WINDOW_ID: string | null = new URLSearchParams(location.search).get('panel');
export const inPanelWindow = PANEL_WINDOW_ID !== null;
/** The phone companion (the companion plugin's page marks its root): one panel at a time over the network, no layout. */
export const inCompanion = document.documentElement.dataset['surface'] === 'companion';
/** A desktop UI a ChattyPop server serves to another machine (its page marks the root): the server's own window, elsewhere. */
export const inRemote = document.documentElement.dataset['surface'] === 'remote';
/** This window is on the server's own screen: it may pick the server's files, open its browser and show the live client. */
export const onServerScreen = !inCompanion && !inRemote;
/** Panels shown outside the main window's layout (a panel window or the phone): no folding, moving or layout menus. */
export const outsideLayout = inPanelWindow || inCompanion;
/** Opens a panel in its own window (or focuses it). */
export const openPanelWindow = (id: string): void => void api.openPanelWindow(id);

/** Built-in and bundled panels the top bar opens inside the app, like Settings. */
export const DIALOG_PANELS: readonly string[] = ['bookmarks', 'search', ...bundledPanels().filter((p) => p.dialog).map((p) => p.id)];
export const isDialogPanel = (id: string): boolean => DIALOG_PANELS.includes(id);
/** In-app panel windows that are open. */
export const [panelDialogs, setPanelDialogs] = createSignal<readonly string[]>([]);
/** Its FloatingWindow id: the key its geometry is saved under. */
export const panelDialogWindowId = (id: string): string => `panel:${id}`;
/** Opens panel `id`'s in-app window, or brings it to the front. */
export function openPanelDialog(id: string): void {
  if (panelDialogs().includes(id)) raiseWindow(panelDialogWindowId(id));
  else setPanelDialogs([...panelDialogs(), id]);
}
export const closePanelDialog = (id: string): void => void setPanelDialogs(panelDialogs().filter((d) => d !== id));

/** Desktop Rules has its own window. The phone keeps the Rules page in Settings. */
export const RULES_SECTION = 'rules';
export const [rulesOpen, setRulesOpen] = createSignal(false);
export const openRules = (): void => openSettingsAt(RULES_SECTION);

/** Whether the Settings dialog is open. Overlays hide the native Discord view, which always paints on top. */
export const [settingsOpen, setSettingsOpen] = createSignal(false);
/** Settings' open tab id, restored on start (null: the first tab). */
export const [settingsTab, setSettingsTab] = createSetting<string | null>(SETTINGS_KEYS.settingsTab, null, (v) => textOrNull(v));
/** Each Settings page's open section id, by page id, restored on start. */
export const [settingsSections, setSettingsSections] = createSetting<Record<string, string>>(
  SETTINGS_KEYS.settingsSections,
  {},
  recordOf((v): v is string => typeof v === 'string'),
);
/** A Settings section to show next (its tab id); the dialog consumes it. */
export const [settingsSection, setSettingsSection] = createSignal<string | null>(null);
/** Opens Settings at one section. */
export function openSettingsAt(section: string): void {
  if (section === RULES_SECTION && !inCompanion) {
    if (rulesOpen()) raiseWindow(RULES_SECTION);
    else setRulesOpen(true);
    return;
  }
  setSettingsSection(section);
  setSettingsOpen(true);
}

/** Whether the channel switcher (views/switcher) is open. */
export const [switcherOpen, setSwitcherOpen] = createSignal(false);

/** The layout draws over its panels (a drag, placing a panel, its menus): native Discord hides so the pointer reaches it. */
export const [layoutOverlay, setLayoutOverlay] = createSignal(false);

export { lightbox, setLightbox, type LightboxImage, type LightboxGallery, type LightboxPanel } from './lightbox';

/** The message a Jev check is open for. */
export const [jevCheckFor, setJevCheckFor] = createSignal<ArchiveMessage | null>(null);
/** The channel an "Ask Jev" run is open for (custom Jev call over its latest messages). */
export const [jevAskChannel, setJevAskChannel] = createSignal<string | null>(null);

export interface ContextMenuState {
  x: number;
  y: number;
  /** Non-empty groups only. */
  groups: MenuGroup[];
  /** A message's menu: its quick reactions lead it. */
  reactTo?: ArchiveMessage;
  /** A message's menu: the id of the message, whose row stays highlighted while it is open. */
  messageId?: string;
  /** A menu below its anchor: the anchor's top, which the menu ends at instead when no room is below. */
  flipY?: number;
  /**
   * Where it renders, for a menu opened inside a popover (a picker): presses on it are then inside that popover, which
   * stays open. Default: the app's overlay layer.
   */
  mount?: HTMLElement;
}
/** The open right-click menu, at viewport coordinates. */
export const [contextMenu, setContextMenu] = createSignal<ContextMenuState | null>(null);
/** O(1) context-menu matcher for message rows; notifies only the row whose menu opens or closes. */
export const isContextMenuMessage = containedRoot(() => createSelector<string | null, string>(() => contextMenu()?.messageId ?? null));

/** Opens `groups` as the right-click menu at the pointer, in place of the browser's; empty groups are dropped, and nothing opens when all are. */
export function openContextMenu(e: MouseEvent, groups: MenuGroup[], opts: Pick<ContextMenuState, 'reactTo' | 'messageId' | 'mount'> = {}): void {
  const shown = groups.filter((g) => g.items.length > 0);
  if (!shown.length) return;
  e.preventDefault();
  setContextMenu({ x: e.clientX, y: e.clientY, groups: shown, ...opts });
}

/** Opens `groups` as a menu at `anchor`: under it (a bar's button; above when no room is below), or beside it (a flyout from a row's menu). */
export function openMenuAt(anchor: Element, groups: MenuGroup[], side: 'below' | 'beside' = 'below'): void {
  const shown = groups.filter((g) => g.items.length > 0);
  if (!shown.length) return;
  const r = anchor.getBoundingClientRect();
  setContextMenu(side === 'below' ? { x: r.left, y: r.bottom, flipY: r.top, groups: shown } : { x: r.right, y: r.top, groups: shown });
}

export const [placingPanel, setPlacingPanel] = createSignal<LayoutPanelId | null>(null);
