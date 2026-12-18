import { Overlays } from '@/frame/Overlays';
import { TopBar } from '@/frame/TopBar';
import { LayoutRoot } from '@/layout/LayoutRoot';
import { syncSplashTheme, syncUnreadBadge } from '@/state/desktop';
import { listenForShortcuts } from '@/state/shortcuts';
import { showStorageNotice } from '@/state/storage';
import { PanelDialogs } from '@/views/panelDialog/PanelDialogs';
import { PluginWindows } from '@/views/pluginWindows/PluginWindows';
import { RulesDialog } from '@/views/settings/rules/RulesSection';
import { SettingsDialog } from '@/views/settings/SettingsDialog';
import { ChannelSwitcher } from '@/views/switcher/ChannelSwitcher';
import { Contained } from '@/ui/contained';

export function App() {
  syncUnreadBadge();
  syncSplashTheme();
  listenForShortcuts();
  showStorageNotice();
  // Structural frame only: top bar over the layout area.
  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', width: '100%', height: '100%' }}>
      <Contained name="The top bar" shows="line"><TopBar /></Contained>
      <div style={{ flex: '1 1 0', 'min-height': 0, display: 'flex' }}>
        <Contained name="The layout" shows="block"><LayoutRoot /></Contained>
      </div>
      <Contained name="Rules" shows="block"><RulesDialog /></Contained>
      <Contained name="Settings" shows="block"><SettingsDialog /></Contained>
      <Contained name="Panel windows" shows="block"><PanelDialogs /></Contained>
      <Contained name="Plugin windows" shows="block"><PluginWindows /></Contained>
      <Contained name="The channel switcher" shows="block"><ChannelSwitcher /></Contained>
      <Contained name="Menus and viewers" shows="line"><Overlays /></Contained>
    </div>
  );
}
