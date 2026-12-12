// The Archive unread banner's plugin actions (archiveUnread slot) and the one open above the log, for the range frozen at its click.
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { createEffect, createSignal, type Accessor } from 'solid-js';
import type { UnreadMark } from '@shared/contract';
import type { ArchiveUnreadProps, ArchiveUnreadView } from '@/plugins/messageSlots';
import { archiveUnreadItems } from '@/plugins/slots';
import { archiveChannelId } from './archive';
import { onAppEvent } from './events';
import { selfId } from './ownMessages';

type ArchiveUnreadItem = ArchiveUnreadView & { id: string };
/** An opened action: one object for its whole life, so a keyed view keeps one instance. */
type ActiveArchiveUnread = { Component: ArchiveUnreadView['Component']; props: ArchiveUnreadProps };

export interface ArchiveUnread {
  items: Accessor<readonly ArchiveUnreadItem[]>;
  open(item: ArchiveUnreadItem, mark: UnreadMark): void;
  active: Accessor<ActiveArchiveUnread | null>;
}

/**
 * The desktop Archive view's unread actions; one opens at a time. It outlives banner dismissal and same-channel jumps, and
 * ends on close, a channel, identity or privacy change, or once its item is no longer offered (plugin off or reloaded).
 */
export function createArchiveUnread(): ArchiveUnread {
  const [opened, setOpened] = createSignal<{ item: ArchiveUnreadItem; self: string | null; active: ActiveArchiveUnread } | null>(null);
  const end = (): void => void setOpened(null);
  createEffect(() => {
    const o = opened();
    if (o && (archiveChannelId() !== o.active.props.channelId || selfId() !== o.self || !archiveUnreadItems().includes(o.item))) end();
  });
  onCleanup(onAppEvent('privacy-changed', end));
  return {
    items: archiveUnreadItems,
    open(item, mark) {
      if (opened()) return;
      const active: ActiveArchiveUnread = {
        Component: item.Component,
        props: {
          channelId: mark.channelId, firstId: mark.firstId, firstTs: mark.firstTs, untilTs: Date.now(), count: mark.count,
          // A closed instance's late call doesn't end a newer one.
          onClose: () => void (opened()?.active === active && end()),
        },
      };
      setOpened({ item, self: selfId(), active });
    },
    active: () => opened()?.active ?? null,
  };
}
