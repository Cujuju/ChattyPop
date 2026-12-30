// The Archive view's footer slot (chatFooter): what the host itself puts there.
import { Show } from 'solid-js';
import type { HostChatFooterItem } from '@/plugins/messageSlots';
import { channelSigil } from '@/state/directory';
import { postingUnlocked } from '@/state/posting';
import { Composer } from './compose/Composer';

/** The message box, drawn while posting is unlocked. */
export const HOST_FOOTER: readonly HostChatFooterItem[] = [
  {
    id: 'composer',
    Component: (p) => (
      <Show when={postingUnlocked()}>
        <Composer
          ref={p.measure}
          holdSheetPlace={p.holdSheetPlace}
          channelId={p.channel.id}
          guildId={p.channel.guildId ?? ''}
          target={`${channelSigil(p.channel)}${p.channel.name}`}
        />
      </Show>
    ),
  },
];
