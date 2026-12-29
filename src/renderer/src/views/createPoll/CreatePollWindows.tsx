// The desktop's Create Poll, from the "+" menu: a pop-out window like the app's other forms (a bot's form, Forward), one
// per channel. The question, the answers, the length and multiple choice, then Cancel and Post on its foot.
import { For, Show } from 'solid-js';
import { POLL_QUESTION_MAX } from '@shared/polls';
import { DURATION_OPTIONS, createPollDraft } from '@/panels/chat/compose/pollDraft';
import { PollAnswers } from '@/panels/chat/compose/PollAnswers';
import styles from '@/panels/chat/compose/Poll.module.css';
import { closeCreatePoll, createPollChannels, createPollWindowId } from '@/state/createPoll';
import { look } from '@/theme/look';
import { FloatingWindow, WindowHeader } from '@/ui/FloatingWindow';
import { Select } from '@/ui/Select';
import chrome from '@/ui/WindowChrome.module.css';

/** The saved geometry every channel's window shares. */
const GEOMETRY_KEY = 'createPoll';

function CreatePollForm(props: { channelId: string; onClose: () => void }) {
  const d = createPollDraft(props.channelId);

  return (
    <form
      class={styles.window}
      onSubmit={(e) => {
        e.preventDefault();
        d.post(props.onClose);
      }}
    >
      <div class={styles.form}>
        <label class="cp-field">
          <span class="cp-label">Question</span>
          <input
            type="text"
            class={styles.question}
            maxLength={POLL_QUESTION_MAX}
            placeholder="What question do you want to ask?"
            value={d.question()}
            onInput={(e) => d.setQuestion(e.currentTarget.value)}
            autofocus
          />
        </label>
        <div class="cp-field" role="group" aria-label="Answers">
          <span class="cp-label">Answers</span>
          <PollAnswers draft={d} />
        </div>
        <div class={styles.options}>
          <label class={`cp-field ${styles.duration}`}>
            <span class="cp-label">Duration</span>
            <Select value={String(d.hours())} options={DURATION_OPTIONS} onChange={(v) => d.setHours(Number(v))} />
          </label>
          <label class={`cp-check ${styles.multiple}`}>
            <input type="checkbox" checked={d.multiselect()} onChange={(e) => d.setMultiselect(e.currentTarget.checked)} />
            Allow multiple answers
          </label>
        </div>
        <Show when={d.shownError()}>
          {(err) => (
            <p class="cp-error" role="alert">
              {err()}
            </p>
          )}
        </Show>
        <Show when={d.action.error()}>
          {(err) => (
            <p class="cp-error" role="alert">
              {err()}
            </p>
          )}
        </Show>
      </div>
      <div class={`${styles.foot} ${look.ruleAbove}`}>
        <div class={`cp-actions ${styles.actions}`}>
          <button type="button" class="cp-button" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" class="cp-primary" disabled={d.action.busy()}>
            {d.action.busy() ? 'Scheduling…' : d.scheduling() ? 'Schedule' : 'Post'}
          </button>
        </div>
      </div>
    </form>
  );
}

function CreatePollWindow(props: { channelId: string }) {
  const titleId = `${createPollWindowId(props.channelId)}-title`;
  const close = (): void => closeCreatePoll(props.channelId);
  return (
    <FloatingWindow id={createPollWindowId(props.channelId)} geometryKey={GEOMETRY_KEY} open class={`${chrome.dialog} ${chrome.form}`} aria-labelledby={titleId} onClose={close}>
      <WindowHeader title="Create Poll" titleId={titleId} classes={chrome} closeLabel="Close window" onClose={close} />
      <CreatePollForm channelId={props.channelId} onClose={close} />
    </FloatingWindow>
  );
}

/** Every open Create Poll window; each app window shows the ones opened in it. */
export function CreatePollWindows() {
  return <For each={createPollChannels()}>{(channelId) => <CreatePollWindow channelId={channelId} />}</For>;
}
