// A hovered message's Edit, Reply and Forward (hoverActions), each shown only where it applies.
import { Show } from 'solid-js';
import { HOST_HOVER_ACTIONS } from '@shared/anchors';
import type { HostHoverAction } from '@/plugins/messageSlots';
import { POSTING_ACTIONS, type HoverActionId } from '@/state/postingActions';
import { SolidIcon } from '@/ui/solidIcons';
import { HoverBarButton } from './HoverBarButton';

/** Action `id`'s hover-bar button, drawn while its message offers it. */
const button = (id: HoverActionId): HostHoverAction => {
  const a = POSTING_ACTIONS[id];
  return {
    id,
    Component: (p) => (
      <Show when={a.shown(p.message)}>
        <HoverBarButton label={a.label} icon={(c) => <SolidIcon name={a.icon} class={c} />} onClick={() => a.run(p.message)} />
      </Show>
    ),
  };
};

export const HOST_HOVER_ITEMS: readonly HostHoverAction[] = HOST_HOVER_ACTIONS.map(button);
