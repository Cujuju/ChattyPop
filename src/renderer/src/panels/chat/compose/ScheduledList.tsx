// The channel's scheduled messages, soonest first, as Discord's Scheduled inbox lists them: each one's send time and
// state, and its edit, reschedule, send-now and cancel actions.
import { timeFormat } from '@shared/hourCycle';
import { DISCORD_TEXT_MAX } from '@shared/discord';
import { For, Show, createSignal, onMount } from 'solid-js';
import { HoldIndicator, useHoldAction } from '@cujuju/solidjs-hold-action';
import { AuthorName } from '@/panels/chat/AuthorName';
import { openArchive } from '@/state/archive';
import { channelById, channelSigil, directory } from '@/state/directory';
import { createOwnAuthor } from '@/state/ownMessages';
import { clearScheduleUnconfirmed, refreshScheduledMessages, removeScheduledMessage, scheduledForChannel, scheduledListError, scheduledLoading, schedulingUnconfirmed, updateScheduledMessage } from '@/state/scheduledMessages';
import { look } from '@/theme/look';
import { createAction } from '@/ui/action';
import { GuildIcon } from '@/ui/GuildIcon';
import { Icon } from '@/ui/icons';
import { Markdown } from '@/ui/Markdown';
import { Avatar } from '@/ui/MessageRow';
import { SolidIcon, type SolidIconName } from '@/ui/solidIcons';
import { SUPPRESS_NOTIFICATIONS } from '@shared/compose';
import type { ArchiveMessage } from '@shared/contract';
import { scheduleTimeLabel, scheduledStateLabel, type ScheduledMessage } from '@shared/scheduledMessages';
import { SchedulePicker } from './SchedulePicker';
import page from './Page.module.css';
import styles from './ScheduledList.module.css';

/** Discord's state for a send still waiting; any other is an error it reports. */
const STATE_SCHEDULED = 0;

/** When a message goes out, in full. */
const SEND_AT = timeFormat({ dateStyle: 'long', timeStyle: 'short' });

/** Cancel only after a full hold; the toolkit stops the timer when the button leaves the tree. */
function CancelScheduledButton(props: { busy: boolean; onCancel: () => void }) {
  const hold = useHoldAction({ durationMs: 1_000, enabled: () => !props.busy, onComplete: props.onCancel });
  const label = 'Hold for 1 second to cancel scheduled message';
  return (
    <button type="button" class={`${styles.tool} ${look.button} ${look.text}`} data-variant="raised" data-tone={hold.holding() ? 'danger' : undefined}
      aria-label={label} title={label} disabled={props.busy} {...hold.handlers} onPointerCancel={hold.cancel} onBlur={hold.cancel}
      onContextMenu={(e) => e.preventDefault()} onClick={(e) => { if (hold.shouldSuppressClick()) e.preventDefault(); }}>
      <SolidIcon name="trash" class={styles.toolIcon} />
      <Show when={hold.holding()}><HoldIndicator progress={hold.progress} shape="rect" strokePlacement="outside" /></Show>
    </button>
  );
}

function ScheduledItem(props: { item: ScheduledMessage; author: ArchiveMessage['author'] | null; onOpenChannel: () => void; onReschedule: (item: ScheduledMessage) => void }) {
  const action = createAction();
  const [editing, setEditing] = createSignal(false);
  const [confirmSend, setConfirmSend] = createSignal(false);
  const [text, setText] = createSignal('');
  const files = (): string => props.item.attachment_uploads?.map((a) => a.filename).join(', ') ?? '';
  const preview = (): string => props.item.create_args.content || (files() ? '' : 'Sticker or poll');
  const channel = () => channelById(props.item.create_args.channel_id);
  const guild = () => channel() && channelSigil(channel()!) === '#' ? directory().find((g) => g.id === channel()!.guildId) : undefined;
  const category = () => guild()?.channels.find((c) => c.id === channel()?.parentId);
  const place = (): string => guild() ? `${guild()!.name}${category() ? ` › ${category()!.name}` : ''}` : !channel() ? 'Channel unavailable' : channel()!.kind === 3 ? 'Group Message' : 'Direct Messages';
  const author = (): ArchiveMessage['author'] => {
    if (props.author?.id === props.item.user_id) return props.author;
    const user = props.item.message_preview?.author;
    return {
      id: props.item.user_id, name: user?.global_name ?? user?.username ?? 'You', username: user?.username ?? null,
      avatar: user?.avatar ?? null, decoration: user?.avatar_decoration_data?.asset ?? null,
      color: null, gradient: null, font: null, roleIcon: null, tag: null, app: null,
    };
  };
  const scheduledDate = (): string => SEND_AT.format(new Date(props.item.send_at_timestamp));
  const failed = (): boolean => props.item.state !== STATE_SCHEDULED;
  const startEdit = (): void => {
    setText(`${props.item.create_args.flags & SUPPRESS_NOTIFICATIONS ? '@silent ' : ''}${props.item.create_args.content}`);
    setEditing(true);
  };
  const tool = (icon: SolidIconName, label: string, run: () => void) => (
    <button type="button" class={`${styles.tool} ${look.button}`} data-variant="raised" aria-label={label} title={label} disabled={action.busy()} onClick={run}>
      <SolidIcon name={icon} class={styles.toolIcon} />
    </button>
  );
  return (
    <article class={`${styles.item} ${look.card}`}>
      <div class={`${styles.schedule} ${look.ruleBelow}`} data-rule="subtle">
        <time class={`${styles.sendTime} ${look.text}`} data-size="sm" data-weight="medium" data-tone="secondary" dateTime={props.item.send_at_timestamp}>
          <SolidIcon name="clock" class={styles.timeIcon} />
          <span>Message scheduled for {scheduledDate()}</span>
        </time>
        <Show when={failed()}>
          <span class={`${styles.state} ${look.status} ${look.text}`} data-tint="danger" data-size="xs" data-weight="medium">
            {scheduledStateLabel(props.item.state)}
          </span>
        </Show>
      </div>
      <div class={`${styles.destination} ${look.ruleBelow}`} data-rule="subtle">
        <button type="button" class={`${styles.channel} ${look.quietButton}`} aria-label={`Open ${channel()?.name ?? 'channel'}`} onClick={props.onOpenChannel}>
          <Show when={guild()} fallback={<span class={`${styles.channelIcon} ${look.actionDisc}`} aria-hidden="true"><SolidIcon name="message" class={styles.toolIcon} /></span>}>
            {(server) => <span class={styles.channelIcon}><GuildIcon id={server().id} name={server().name} icon={server().icon} /></span>}
          </Show>
          <Icon name="chevronRight" class={styles.chevron} />
          <span class={styles.channelText}>
            <span class={`${styles.channelName} ${look.text}`} data-size="md" data-weight="semibold" data-tone="primary">{channel() ? channelSigil(channel()!) : '#'} {channel()?.name ?? 'Unknown channel'}</span>
            <span class={`${styles.place} ${look.text}`} data-size="xs" data-tone="secondary">{place()}</span>
          </span>
        </button>
        <Show when={!editing() && !confirmSend()}>
          <div class={styles.tools}>
            {tool('send', 'Send now', () => setConfirmSend(true))}
            {tool('edit', 'Edit message', startEdit)}
            {tool('clock', 'Reschedule', () => props.onReschedule(props.item))}
            <CancelScheduledButton busy={action.busy()} onCancel={() => { if (!action.busy()) void action.run(() => removeScheduledMessage(props.item.scheduled_message_id)); }} />
          </div>
        </Show>
      </div>
      <div class={styles.message}>
        <Avatar author={author()} />
        <div class={styles.messageBody}>
          <div class={styles.authorLine}>
            <span class={`${styles.author} ${look.text}`} data-size="base"><AuthorName author={author()} /></span>
            <time class={look.text} data-size="xs" data-tone="muted" dateTime={props.item.send_at_timestamp}>{scheduleTimeLabel(props.item.send_at_timestamp)}</time>
          </div>
          <Show
            when={editing()}
            fallback={
              <Show when={preview()}>
                <div class={`${styles.preview} ${look.text}`} data-size="base" data-tone="primary"><Markdown text={preview()} /></div>
              </Show>
            }
          >
            <textarea class={styles.editor} aria-label="Edit scheduled message" rows={3} value={text()} maxLength={DISCORD_TEXT_MAX} autofocus onInput={(e) => setText(e.currentTarget.value)} />
            <div class={styles.actions}>
              <button type="button" class={look.button} data-variant="raised" disabled={action.busy()} onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" class={look.button} data-variant="primary" disabled={action.busy()} onClick={() => void action.run(async () => {
                await updateScheduledMessage({ id: props.item.scheduled_message_id, content: text() });
                setEditing(false);
              })}>Save</button>
            </div>
          </Show>
          <Show when={files()}>
            <span class={`${styles.files} ${look.text}`} data-size="sm" data-tone="muted"><SolidIcon name="file" class={styles.toolIcon} />{files()}</span>
          </Show>
          <Show when={confirmSend()}>
            <div class={styles.actions}>
              <span class={`${styles.question} ${look.text}`} data-size="sm" data-weight="medium">Send it now?</span>
              <button type="button" class={look.button} data-variant="raised" disabled={action.busy()} onClick={() => setConfirmSend(false)}>Keep</button>
              <button type="button" class={look.button} data-variant="primary" disabled={action.busy()} onClick={() => void action.run(() => removeScheduledMessage(props.item.scheduled_message_id, true))}>
                Send Now
              </button>
            </div>
          </Show>
          <Show when={action.error()}>{(error) => <p class="cp-error" role="alert">{error()}</p>}</Show>
        </div>
      </div>
    </article>
  );
}

export function ScheduledList(props: { channelId: string; onClose: () => void }) {
  let dialog!: HTMLDialogElement;
  const action = createAction();
  const [reschedule, setReschedule] = createSignal<ScheduledMessage | null>(null);
  const items = (): ScheduledMessage[] => scheduledForChannel(props.channelId);
  const author = createOwnAuthor(() => props.channelId);
  onMount(() => { dialog.showModal(); void refreshScheduledMessages(); });
  return (
    <>
      <dialog ref={dialog} class={`${page.page} ${styles.dialog} ${look.page}`} aria-label="Scheduled Messages" onClose={props.onClose}>
        <header class={`${styles.header} ${look.band} ${look.ruleBelow}`}>
          <h1 class={`${styles.title} ${look.text}`} data-size="lg" data-weight="semibold" data-tracking="title">Scheduled Messages</h1>
          <div class={styles.headerActions}>
            <button type="button" class={`${styles.headerButton} ${look.iconButton}`} data-variant="window" aria-label="Refresh scheduled messages" title="Refresh scheduled messages" disabled={scheduledLoading()} onClick={() => void refreshScheduledMessages()}>
              <Icon name="refresh" class={styles.headerIcon} />
            </button>
            <button type="button" class={`${styles.headerButton} ${look.iconButton}`} data-variant="window" aria-label="Close scheduled messages" title="Close" onClick={() => dialog.close()}>
              <Icon name="close" class={styles.headerIcon} />
            </button>
          </div>
        </header>
        {/* Takes the opening focus, so the header's first button shows no focus ring. */}
        <div class={`${page.body} ${styles.body} ${look.silentFocus}`} tabIndex={-1} autofocus>
          <Show when={schedulingUnconfirmed(props.channelId)}>
            <div class={`${styles.notice} ${look.banner}`}>
              <p class={look.text} data-size="sm">Your last schedule wasn't confirmed by Discord. If it isn't listed here, you can try again.</p>
              <div class={styles.actions}>
                <button type="button" class={look.button} data-variant="raised" disabled={scheduledLoading() || !!scheduledListError()} onClick={() => clearScheduleUnconfirmed(props.channelId)}>
                  It isn't listed
                </button>
              </div>
            </div>
          </Show>
          <Show when={scheduledListError()}>{(error) => <p class="cp-error" role="alert">{error()}</p>}</Show>
          <Show when={!items().length && !scheduledListError()}>
            <div class={styles.empty}>
              <span class={`${styles.emptyMark} ${look.actionDisc}`} aria-hidden="true"><SolidIcon name="clock" class={styles.emptyIcon} /></span>
              <span class={look.text} data-size="md" data-weight="semibold">{scheduledLoading() ? 'Loading…' : 'Nothing scheduled here'}</span>
              <Show when={!scheduledLoading()}>
                <span class={look.text} data-size="sm" data-tone="muted">Choose + → Schedule Message to send one later.</span>
              </Show>
            </div>
          </Show>
          <For each={items()}>{(item) => <ScheduledItem item={item} author={author() ?? null} onReschedule={setReschedule} onOpenChannel={() => {
            dialog.close();
            void openArchive(item.create_args.channel_id);
          }} />}</For>
          <Show when={action.error()}>{(error) => <p class="cp-error" role="alert">{error()}</p>}</Show>
        </div>
      </dialog>
      <Show when={reschedule()}>
        {(item) => (
          <SchedulePicker channelId={props.channelId} initial={item().send_at_timestamp} replyId={item().create_args.message_reference?.message_id}
            onClose={() => setReschedule(null)} onPick={(timestamp) => void action.run(() => updateScheduledMessage({ id: item().scheduled_message_id, scheduledTimestamp: timestamp }))} />
        )}
      </Show>
    </>
  );
}
