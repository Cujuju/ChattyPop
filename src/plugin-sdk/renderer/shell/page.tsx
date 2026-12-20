// Plugin pages load theme and registry bootstrap before entry. Rendering waits for installed plugin registry completion.
import type { JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { rendererPluginsInstalled } from '@/plugins/installed';
import { phoneDirectory } from '@/state/phoneDirectory';
import { preparePhoneArchive } from '@/state/archive';
import { inCompanion } from '@/state/ui';
import { applyTheme } from '@/state/preferences';
import type { PhoneTextSize } from '@shared/phoneLook';
import { Contained } from '@/ui/contained';
import { holdImeKeys } from '@/ui/keys';

/** Wears the phone's text size (its Settings): theme/phone.css keys its type ramp on html data-text-size. */
export function showPhoneTextSize(size: PhoneTextSize): void {
  document.documentElement.dataset['textSize'] = size;
}

/** Renders a plugin page's view into #root, wearing the owner's theme, once the plugin registry is installed. */
export function startPage(view: () => JSX.Element): void {
  // As in the app's own windows (boot.tsx): an input method's keys reach no app handler.
  holdImeKeys(window);
  function Page() {
    applyTheme();
    return inCompanion ? preparePhoneArchive(view) : view();
  }
  void rendererPluginsInstalled().then(() => {
    render(() => <Contained name="ChattyPop" shows="page"><Page /></Contained>, document.getElementById('root')!);
    phoneDirectory.pageMounted();
  });
}
