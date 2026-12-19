import { Show, createMemo } from 'solid-js';
import type { ArchiveMessage } from '@shared/contract';
import { archiveChannelId, archiveDensity, archiveState, atNewest, isFocusedMessage } from '@/state/archive';
import { isSelected } from '@/state/messageSelection';
import { createOwnAuthor, isEditingMessage, isSelf } from '@/state/ownMessages';
import { outgoing, type Outgoing } from '@/state/outbox';
import { dayLabel, localDayKey } from '@/ui/dates';
import { DayDivider } from '@/ui/DayDivider';
import { canGroupMessage, GROUP_GAP_MS } from '@/ui/messageGrouping';
import type { VirtualLog } from '@/ui/virtualLog';
import { VirtualRows } from '@/ui/VirtualRows';
import { MessageRow } from './MessageRow';
import { PendingRow } from './PendingRow';
import styles from './Archive.module.css';

/** A day divider names the message it heads. */
export type ArchiveRow =
  | { kind: 'day'; key: string; label: string; messageId: string }
  | { kind: 'msg'; key: string; index: number; message: ArchiveMessage; grouped: boolean }
  | { kind: 'pending'; key: string; outgoing: Outgoing; own: ArchiveMessage['author'] | null; grouped: boolean };

/** Archive messages, day dividers and pending sends in display order. */
export function createArchiveRows() {
  const ownAuthor = createOwnAuthor(archiveChannelId);
  const archive = createMemo(() => {
    const items = archiveState.items;
    const out: ArchiveRow[] = [];
    let lastDayKey: number | null = null;
    let prev: ArchiveMessage | undefined;
    for (const m of items) {
      const dayKey = localDayKey(m.ts);
      const newDay = dayKey !== lastDayKey;
      if (newDay) out.push({ kind: 'day', key: `day-${m.id}`, label: dayLabel(m.ts), messageId: m.id });
      lastDayKey = dayKey;
      const grouped = !newDay && canGroupMessage(prev, m);
      out.push({ kind: 'msg', key: m.id, index: out.length, message: m, grouped });
      prev = m;
    }
    return { rows: out, items, prev };
  });
  return createMemo<ArchiveRow[]>(() => {
    const { rows, items, prev } = archive();
    const channelId = archiveChannelId();
    if (!channelId || !atNewest()) return rows;
    const pending = outgoing(channelId);
    if (!pending.length) return rows;
    const own = items.findLast((m) => isSelf(m.author.id))?.author ?? ownAuthor() ?? null;
    let grouped = prev !== undefined && isSelf(prev.author.id) && Date.now() - prev.ts < GROUP_GAP_MS;
    const out = rows.slice();
    for (const o of pending) {
      out.push({ kind: 'pending', key: `pending-${o.id}`, outgoing: o, own, grouped });
      grouped = true;
    }
    return out;
  });
}

/** The Archive's virtual message rows share MessageRow with other windows. */
export function ArchiveRows(props: { log: VirtualLog<ArchiveRow> }) {
  return (
    <VirtualRows log={props.log} class={styles.canvas}>
      {(row) => (
        <Show
          when={row().kind !== 'pending'}
          fallback={
            <PendingRow
              outgoing={(row() as Extract<ArchiveRow, { kind: 'pending' }>).outgoing}
              own={(row() as Extract<ArchiveRow, { kind: 'pending' }>).own}
              grouped={(row() as Extract<ArchiveRow, { kind: 'pending' }>).grouped}
              channelId={archiveChannelId()!}
            />
          }
        >
          <Show
            when={row().kind === 'day'}
            fallback={
              <MessageRow
                message={(row() as Extract<ArchiveRow, { kind: 'msg' }>).message}
                grouped={(row() as Extract<ArchiveRow, { kind: 'msg' }>).grouped}
                density={archiveDensity()}
                focused={isFocusedMessage(row().key)}
                selected={isSelected(row().key)}
                editing={isEditingMessage(row().key)}
              />
            }
          >
            <DayDivider label={(row() as Extract<ArchiveRow, { kind: 'day' }>).label} />
          </Show>
        </Show>
      )}
    </VirtualRows>
  );
}
