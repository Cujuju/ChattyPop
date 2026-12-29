import { replyTarget } from '@/state/reply';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { defaultScheduleTime, scheduleTimeLabel, scheduleWindowError } from '@shared/scheduledMessages';
import { For, Show, createSignal, onMount } from 'solid-js';
import { calendarDate, calendarDays, schedulePickerTime } from './schedulePickerTime';
import page from './Page.module.css';
import styles from './SchedulePicker.module.css';

export function SchedulePicker(props: {
  channelId: string;
  initial?: string;
  replyId?: string;
  onPick: (timestamp: string) => void;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;
  const initial = new Date(props.initial ?? defaultScheduleTime());
  const [day, setDay] = createSignal(calendarDate(initial));
  const [hour, setHour] = createSignal(String(initial.getHours() % 12 || 12));
  const [minute, setMinute] = createSignal(String(initial.getMinutes()).padStart(2, '0'));
  const [period, setPeriod] = createSignal<'AM' | 'PM'>(initial.getHours() < 12 ? 'AM' : 'PM');
  const [month, setMonth] = createSignal(new Date(initial.getFullYear(), initial.getMonth(), 1, 12));
  const [now, setNow] = createSignal(Date.now());
  const weekdays = Array.from({ length: 7 }, (_, index) => new Date(2026, 0, 4 + index).toLocaleDateString([], { weekday: 'short' }));
  onMount(() => {
    dialog.showModal();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const replyId = () => props.replyId ?? (replyTarget()?.channelId === props.channelId ? replyTarget()?.id : undefined);
  const timestamp = () => schedulePickerTime(day(), hour(), minute(), period());
  const error = () => scheduleWindowError(timestamp(), now(), replyId());
  const moveMonth = (offset: number) => setMonth((date) => new Date(date.getFullYear(), date.getMonth() + offset, 1, 12));
  const chooseDay = (date: Date) => {
    setDay(calendarDate(date));
    if (date.getFullYear() !== month().getFullYear() || date.getMonth() !== month().getMonth())
      setMonth(new Date(date.getFullYear(), date.getMonth(), 1, 12));
  };
  const dateKey = (event: KeyboardEvent, date: Date) => {
    const offset = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = new Date(date); next.setDate(next.getDate() + offset);
    if (calendarDate(next) < calendarDate(new Date(now()))) return;
    chooseDay(next);
    queueMicrotask(() => dialog.querySelector<HTMLButtonElement>(`[data-date="${calendarDate(next)}"]`)?.focus());
  };
  const pick = () => {
    // Recheck the current clock when confirming, even if a background tab delayed the timer.
    setNow(Date.now());
    if (error()) return;
    props.onPick(new Date(timestamp()).toISOString());
    dialog.close();
  };
  return (
    <dialog ref={dialog} class={`${page.page} ${look.page}`} aria-label="Schedule Message" onClose={props.onClose}>
      <header class={`${styles.header} ${look.chrome}`}>
        <span class={look.text} data-size="lg" data-weight="semibold">Schedule Message</span>
        <button type="button" class={`${styles.iconButton} ${look.iconButton}`} data-variant="window" aria-label="Close" onClick={() => dialog.close()}>
          <Icon name="close" class={styles.icon} />
        </button>
      </header>
      <div class={page.body}>
        <div class={`${styles.calendar} ${look.card}`} role="group" aria-label="Send date">
          <div class={styles.month}>
            <button type="button" class={`${styles.iconButton} ${look.iconButton}`} aria-label="Previous month" onClick={() => moveMonth(-1)}>
              <Icon name="chevronLeft" class={styles.icon} />
            </button>
            <span class={look.text} data-weight="semibold" aria-live="polite">{month().toLocaleDateString([], { month: 'long', year: 'numeric' })}</span>
            <button type="button" class={`${styles.iconButton} ${look.iconButton}`} aria-label="Next month" onClick={() => moveMonth(1)}>
              <Icon name="chevronRight" class={styles.icon} />
            </button>
          </div>
          <div class={styles.days}>
            <For each={weekdays}>{(name) => <span class={`${styles.weekday} ${look.text}`} data-size="xs" data-tone="muted" aria-hidden="true">{name}</span>}</For>
            <For each={calendarDays(month())}>{(date) => (
              <button type="button" class={`${styles.day} ${look.button} ${look.text}`} data-date={calendarDate(date)}
                data-variant={day() === calendarDate(date) ? 'primary' : undefined}
                data-tone={day() === calendarDate(date) ? undefined : calendarDate(date) < calendarDate(new Date(now())) || date.getMonth() !== month().getMonth() ? 'muted' : 'primary'}
                aria-label={date.toLocaleDateString([], { dateStyle: 'full' })} aria-pressed={day() === calendarDate(date)}
                aria-current={calendarDate(date) === calendarDate(new Date(now())) ? 'date' : undefined}
                disabled={calendarDate(date) < calendarDate(new Date(now()))}
                onClick={() => chooseDay(date)} onKeyDown={(event) => dateKey(event, date)}>{date.getDate()}</button>
            )}</For>
          </div>
        </div>
        <div class={styles.time} role="group" aria-label="Send time">
          <label class={styles.field}>
            <span class={look.text} data-size="xs" data-tone="muted">Hour</span>
            <input type="text" inputmode="numeric" maxlength={2} class={styles.number} value={hour()} aria-label="Hour"
              onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.currentTarget.select()} onInput={(event) => setHour(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); pick(); } }} />
          </label>
          <label class={styles.field}>
            <span class={look.text} data-size="xs" data-tone="muted">Minute</span>
            <input type="text" inputmode="numeric" maxlength={2} class={styles.number} value={minute()} aria-label="Minute"
              onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.currentTarget.select()} onInput={(event) => setMinute(event.currentTarget.value)}
              onBlur={() => { if (/^\d{1,2}$/.test(minute()) && Number(minute()) < 60) setMinute(minute().padStart(2, '0')); }}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); pick(); } }} />
          </label>
          <div class={styles.period} role="group" aria-label="AM or PM">
            <For each={['AM', 'PM'] as const}>{(choice) => <button type="button" class={`${styles.periodButton} ${look.button}`}
              data-variant={period() === choice ? 'primary' : 'raised'} aria-pressed={period() === choice} onClick={() => setPeriod(choice)}>{choice}</button>}</For>
          </div>
        </div>
        <Show when={error()} fallback={
          <p class={look.text} data-size="md">Sends <span class={look.text} data-weight="semibold">{scheduleTimeLabel(new Date(timestamp()).toISOString(), now())}</span></p>
        }>{(message) => <p class="cp-error" role="alert">{message()}</p>}</Show>
        <p class={look.text} data-size="sm" data-tone="muted">In your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Discord sends it even while ChattyPop is closed.</p>
      </div>
      <footer class={`${styles.footer} ${look.ruleAbove}`}>
        <button type="button" class={`${styles.action} ${look.button}`} data-variant="raised" onClick={() => dialog.close()}>Cancel</button>
        <button type="button" class={`${styles.action} ${look.button}`} data-variant="primary" disabled={!!error()} onClick={pick}>Set Time</button>
      </footer>
    </dialog>
  );
}
