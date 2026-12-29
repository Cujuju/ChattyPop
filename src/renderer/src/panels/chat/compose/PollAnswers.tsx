// A poll's answers as Discord's creator lays them out: each an emoji button, its text and a remove button, then Add
// another answer. The emoji button opens the emoji picker for its answer.
import { Index, Show, createSignal } from 'solid-js';
import { EmojiPicker } from '@/panels/chat/compose/EmojiPicker';
import type { EmojiPick } from '@/panels/chat/compose/EmojiTab';
import { asReaction } from '@/state/reactions';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { SolidIcon } from '@/ui/solidIcons';
import { ChatEmoji } from '@/views/settings/DoubleTapEmoji';
import { POLL_ANSWER_MAX, POLL_ANSWERS_MAX, POLL_ANSWERS_MIN } from '@shared/polls';
import type { PollDraftState } from './pollDraft';
import styles from './Poll.module.css';

/** `mount`: where the picker renders; a modal dialog passes itself, since the page outside it is inert. */
export function PollAnswers(props: { draft: PollDraftState; mount?: Node }) {
  const d = props.draft;
  /** The answer whose emoji is being chosen, and the button the picker opens from. */
  const [picking, setPicking] = createSignal<{ index: number; anchor: HTMLElement } | null>(null);
  const closePicker = (): void => {
    picking()?.anchor.focus({ preventScroll: true });
    setPicking(null);
  };
  const pickEmoji = (pick: EmojiPick): void => {
    const p = picking();
    if (p) d.setAnswer(p.index, { emoji: asReaction(pick) });
    closePicker();
  };

  return (
    <div class={styles.answers}>
      {/* Index keys rows by position, so typing (a new answer value) keeps the row's input and its focus. */}
      <Index each={d.answers()}>
        {(a, i) => (
          <div class={styles.answerRow}>
            <button
              type="button"
              class={`${styles.answerButton} ${look.iconButton}`}
              aria-label={`${a().emoji ? 'Change' : 'Choose'} emoji for answer ${i + 1}`}
              title="Emoji"
              aria-haspopup="dialog"
              aria-expanded={picking()?.index === i}
              onClick={(e) => setPicking(picking()?.index === i ? null : { index: i, anchor: e.currentTarget })}
            >
              <Show when={a().emoji} fallback={<Icon name="emoji" class={styles.answerIcon} />}>
                {(emoji) => <ChatEmoji emoji={emoji()} />}
              </Show>
            </button>
            <input
              type="text"
              class={styles.answerInput}
              maxLength={POLL_ANSWER_MAX}
              placeholder="Type your answer"
              aria-label={`Answer ${i + 1}`}
              value={a().text}
              onInput={(e) => d.setAnswer(i, { text: e.currentTarget.value })}
            />
            <button
              type="button"
              class={`${styles.answerButton} ${look.iconButton}`}
              aria-label={`Remove answer ${i + 1}`}
              title="Remove"
              disabled={d.answers().length <= POLL_ANSWERS_MIN}
              onClick={() => d.removeAnswer(i)}
            >
              <SolidIcon name="trash" class={styles.answerIcon} />
            </button>
          </div>
        )}
      </Index>
      <Show when={d.answers().length < POLL_ANSWERS_MAX}>
        <button type="button" class={`${styles.addAnswer} ${look.card} ${look.row}`} onClick={() => d.addAnswer()}>
          <Icon name="plus" class={styles.answerIcon} />
          <span class={look.text} data-size="md" data-tone="secondary">
            Add another answer
          </span>
        </button>
      </Show>
      <Show when={picking()}>
        {(p) => <EmojiPicker anchor={p().anchor} guildId={d.guildId()} mount={props.mount} onPick={pickEmoji} onClose={closePicker} />}
      </Show>
    </div>
  );
}
