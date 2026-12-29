// The composer's scheduling parts: the band over the field (the draft's send time, then the confirmation), the
// button showing the channel's pending scheduled messages, and the picker and list dialogs they open.
import { Match, Show, Switch, createEffect, createSignal, on } from 'solid-js';
import { loadScheduledAvailability, scheduledForChannel, scheduledNotice, scheduledTime, schedulingAvailable, schedulingBusy, schedulingUnconfirmed, setScheduledTime } from '@/state/scheduledMessages';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { SolidIcon } from '@/ui/solidIcons';
import { scheduleTimeLabel } from '@shared/scheduledMessages';
import { SchedulePicker } from './SchedulePicker';
import { ScheduledList } from './ScheduledList';
import styles from './Composer.module.css';

/** The open scheduling dialog and its channel: one composer's at a time, as one dialog shows at a time. */
const [dialog, setDialog] = createSignal<{ channelId: string; kind: 'picker' | 'list' } | null>(null);
export const openScheduleDialog = (channelId: string, kind: 'picker' | 'list'): void => void setDialog({ channelId, kind });

/** The box's top band: the draft's send time (change, cancel), or for a moment after, what was scheduled. */
export function ScheduleBand(props: { channelId: string }) {
  return (
    <Switch>
      <Match when={scheduledTime(props.channelId)}>
        {(time) => (
          <div class={`${styles.replyBar} ${look.replyBand}`}>
            <span class={`${styles.bandMark} ${look.text}`} data-tone="accent"><SolidIcon name="clock" class={styles.bandIcon} /></span>
            <span class={`${styles.replyTo} ${look.text}`} data-tone="muted">
              Sending{' '}
              <span class={look.text} data-tone="secondary" data-weight="semibold">{scheduleTimeLabel(time())}</span>
            </span>
            <Show when={!schedulingAvailable(props.channelId)}>
              <span class={look.text} data-size="sm" data-tone="danger">Scheduling is unavailable here</span>
            </Show>
            <button type="button" class={`${styles.scheduleAction} ${look.quietLink}`} disabled={schedulingBusy(props.channelId)} onClick={() => openScheduleDialog(props.channelId, 'picker')}>
              Change
            </button>
            <button type="button" class={`${styles.scheduleCancel} ${look.quietButton}`} aria-label="Send normally instead" title="Send normally instead" disabled={schedulingBusy(props.channelId)} onClick={() => setScheduledTime(props.channelId, undefined)}>
              <Icon name="close" />
            </button>
          </div>
        )}
      </Match>
      <Match when={scheduledNotice(props.channelId)}>
        {(notice) => (
          <div class={`${styles.replyBar} ${look.replyBand}`} role="status">
            <span class={`${styles.bandMark} ${look.text}`} data-tone="success"><Icon name="check" class={styles.bandIcon} /></span>
            <span class={`${styles.replyTo} ${look.text}`} data-tone="secondary">{notice()}</span>
            <button type="button" class={`${styles.scheduleAction} ${look.quietLink}`} onClick={() => openScheduleDialog(props.channelId, 'list')}>
              View scheduled
            </button>
          </div>
        )}
      </Match>
    </Switch>
  );
}

/** Opens pending messages, including after a creation whose reply was lost and must be checked. */
export function ScheduledButton(props: { channelId: string }) {
  const count = (): number => scheduledForChannel(props.channelId).length;
  const label = (): string => schedulingUnconfirmed(props.channelId) ? 'Check scheduled messages' : `${count()} scheduled ${count() === 1 ? 'message' : 'messages'}`;
  return (
    <Show when={count() > 0 || schedulingUnconfirmed(props.channelId)}>
      <button type="button" class={`${styles.iconButton} ${styles.badged} ${look.boxButton}`} aria-label={label()} title={label()}
        aria-haspopup="dialog" onClick={() => openScheduleDialog(props.channelId, 'list')}>
        <SolidIcon name="clock" />
        <Show when={count() > 0}><span class={`${styles.cornerBadge} ${look.countBadge} ${look.text}`} data-size="2xs" data-weight="semibold" aria-hidden="true">{count()}</span></Show>
      </button>
    </Show>
  );
}

/** Loads the channel's availability as it opens; shows this channel's open dialog. */
export function ScheduleDialogs(props: { channelId: string }) {
  createEffect(on(() => props.channelId, (id) => void loadScheduledAvailability(id)));
  const kind = () => (dialog()?.channelId === props.channelId ? dialog()!.kind : null);
  return (
    <Switch>
      <Match when={kind() === 'picker'}>
        <SchedulePicker channelId={props.channelId} initial={scheduledTime(props.channelId)} onPick={(time) => setScheduledTime(props.channelId, time)} onClose={() => setDialog(null)} />
      </Match>
      <Match when={kind() === 'list'}>
        <ScheduledList channelId={props.channelId} onClose={() => setDialog(null)} />
      </Match>
    </Switch>
  );
}
