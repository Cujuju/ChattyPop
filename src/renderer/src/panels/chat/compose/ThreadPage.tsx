// The phone's New Thread page, opened from the "+" sheet's Thread, as Discord iOS's: the thread's name, private or not,
// and its first message from the page's own message box.
import { DISCORD_TEXT_MAX, THREAD_NAME_MAX } from '@shared/discord';
import { Show, createSignal, onMount } from 'solid-js';
import { channelById } from '@/state/directory';
import { createThread } from '@/state/localCommands';
import { look } from '@/theme/look';
import { createAction } from '@/ui/action';
import { Icon } from '@/ui/icons';
import { SolidIcon } from '@/ui/solidIcons';
import { Switch } from '@/ui/Switch';
import box from './Composer.module.css';
import styles from './Page.module.css';

/** What Discord's field shows while empty. */
const NAME_PLACEHOLDER = 'New Thread';

export function ThreadPage(props: { channelId: string; onClose: () => void }) {
  let dialog!: HTMLDialogElement;
  let nameField!: HTMLInputElement;
  const action = createAction();
  const [name, setName] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [isPrivate, setPrivate] = createSignal(false);
  const [unnamed, setUnnamed] = createSignal(false);
  onMount(() => dialog.showModal());

  const send = async (): Promise<void> => {
    if (!name().trim()) {
      setUnnamed(true);
      nameField.focus();
      return;
    }
    const done = await action.run(async () => {
      await createThread({ channelId: props.channelId, name: name(), message: message(), private: isPrivate() });
      return true;
    });
    if (done) dialog.close();
  };

  return (
    <dialog ref={dialog} class={`${styles.page} ${look.page}`} aria-label="New Thread" onClose={() => props.onClose()}>
      <header class={`${styles.header} ${look.chrome} ${look.ruleBelow}`}>
        <button type="button" class={`${styles.headerButton} ${look.iconButton}`} aria-label="Back" title="Back" onClick={() => dialog.close()}>
          <Icon name="arrowLeft" class={styles.headerIcon} />
        </button>
        <div class={styles.title}>
          <span class={look.text} data-size="lg" data-weight="semibold">
            New Thread
          </span>
          <span class={look.text} data-size="sm" data-tone="secondary">
            {channelById(props.channelId)?.name ?? ''}
          </span>
        </div>
      </header>
      {/* Takes the opening focus, so the header's first button shows no focus ring. */}
      <div class={`${styles.body} ${look.silentFocus}`} tabIndex={-1} autofocus data-end="true">
        <span class={`${styles.threadMark} ${look.actionDisc}`} aria-hidden="true">
          <SolidIcon name="thread" class={styles.threadIcon} />
        </span>
        <label class={styles.field}>
          <span class={look.text} data-size="sm" data-weight="semibold" data-tone="secondary">
            Thread Name{' '}
            <span class={look.text} data-tone="danger" aria-hidden="true">
              *
            </span>
          </span>
          <input
            ref={nameField}
            type="text"
            class={styles.input}
            required
            maxLength={THREAD_NAME_MAX}
            placeholder={NAME_PLACEHOLDER}
            aria-invalid={unnamed() && !name().trim()}
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <label class={`${styles.switchCard} ${look.card}`}>
          <span class={styles.switchText}>
            <span class={look.text} data-size="md" data-weight="medium">
              Private Thread
            </span>
            <span class={look.text} data-size="sm" data-tone="secondary">
              Only people you invite and moderators can see this thread.
            </span>
          </span>
          <Switch checked={isPrivate()} onChange={setPrivate} label="Private Thread" />
        </label>
        <Show when={(unnamed() && !name().trim() && 'Name the thread.') || action.error()}>
          {(err) => (
            <p class="cp-error" role="alert">
              {err()}
            </p>
          )}
        </Show>
      </div>
      <div class={styles.composer}>
        <div class={`cp-stroke ${box.box} ${look.messageBox}`}>
          <div class={box.row}>
            <textarea
              class={`${box.input} ${look.messageField}`}
              rows={1}
              maxLength={DISCORD_TEXT_MAX}
              placeholder="Send a Message"
              aria-label="First message"
              value={message()}
              onInput={(e) => setMessage(e.currentTarget.value)}
            />
            <div class={box.trailing}>
              <button type="button" class={`${box.sendButton} ${look.sendButton}`} aria-label="Start thread" title="Start thread" disabled={action.busy()} onClick={() => void send()}>
                <SolidIcon name="send" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
