// The phone's Create Poll page, opened from the "+" sheet's Poll, as Discord iOS's: a question, answers (each an emoji and
// text; add and remove), then the length and multiple choice on the bottom edge; Post sends it through the outbox.
import { Show, onMount } from 'solid-js';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { Select } from '@/ui/Select';
import { POLL_QUESTION_MAX } from '@shared/polls';
import { DURATION_OPTIONS, createPollDraft } from './pollDraft';
import { PollAnswers } from './PollAnswers';
import styles from './Page.module.css';
import poll from './Poll.module.css';

export function PollPage(props: { channelId: string; onClose: () => void }) {
  let dialog!: HTMLDialogElement;
  const d = createPollDraft(props.channelId);
  onMount(() => dialog.showModal());

  return (
    <dialog ref={dialog} class={`${styles.page} ${look.page}`} aria-label="Create Poll" onClose={() => props.onClose()}>
      <header class={`${styles.header} ${look.chrome}`}>
        <button type="button" class={`${styles.headerButton} ${look.iconButton}`} aria-label="Close" title="Close" onClick={() => dialog.close()}>
          <Icon name="close" class={styles.headerIcon} />
        </button>
        <div class={styles.title} data-centred="true">
          <span class={look.text} data-size="lg" data-weight="semibold">
            Create Poll
          </span>
        </div>
        <button type="button" class={`${styles.headerAction} ${look.link}`} disabled={d.action.busy()} onClick={() => d.post(() => dialog.close())}>
          <span class={look.text} data-size="md" data-weight="semibold" data-tone="accent">
            {d.scheduling() ? 'Schedule' : 'Post'}
          </span>
        </button>
      </header>
      {/* Takes the opening focus, so the header's first button shows no focus ring. */}
      <div class={`${styles.body} ${look.silentFocus}`} tabIndex={-1} autofocus>
        <label class={styles.field}>
          <span class={look.text} data-size="sm" data-weight="semibold" data-tone="secondary">
            Question
          </span>
          <input type="text" class={styles.input} maxLength={POLL_QUESTION_MAX} placeholder="What question do you want to ask?" value={d.question()} onInput={(e) => d.setQuestion(e.currentTarget.value)} />
        </label>
        <div class={styles.field} role="group" aria-label="Answers">
          <span class={look.text} data-size="sm" data-weight="semibold" data-tone="secondary">
            Answers
          </span>
          <PollAnswers draft={d} mount={dialog} />
        </div>
        <Show when={d.shownError()}>
          {(err) => (
            <p class="cp-error" role="alert">
              {err()}
            </p>
          )}
        </Show>
        <Show when={d.action.error()}>{(error) => <p class="cp-error" role="alert">{error()}</p>}</Show>
      </div>
      <div class={`${poll.settings} ${look.chrome}`}>
        <div class={`${poll.settingRow} ${look.valueRow} ${look.ruleBelow}`}>
          <span class={look.text} data-size="md">
            Duration
          </span>
          <span class={look.text} data-size="md" data-tone="secondary">
            {d.durationLabel()}
          </span>
          <Icon name="chevronRight" class={poll.chevron} />
          <Select class={`${poll.cover} ${look.coverControl}`} label="Duration" value={String(d.hours())} options={DURATION_OPTIONS} onChange={(v) => d.setHours(Number(v))} />
        </div>
        <label class={`${poll.settingRow} ${look.toggleLabel}`}>
          <span class={look.text} data-size="md">
            Allow Multiple Answers
          </span>
          <input type="checkbox" checked={d.multiselect()} onChange={(e) => d.setMultiselect(e.currentTarget.checked)} />
        </label>
      </div>
    </dialog>
  );
}
