import { Show, createSignal, onMount } from 'solid-js';
import type { CustomEmoji } from '@shared/emoji';
import { cancelEdit, editSession, editText, saveEdit, setEditText } from '@/state/ownMessages';
import { inCompanion } from '@/state/ui';
import { look } from '@/theme/look';
import { createAction } from '@/ui/action';
import { EmojiTextField, type DraftFieldHandle } from '@/ui/DraftField';
import { enterSends, enterToSend } from '@/ui/enterToSend';
import { SolidIcon } from '@/ui/solidIcons';
import { EmojiPicker } from './compose/EmojiPicker';
import type { EmojiPick } from './compose/EmojiTab';
import styles from './MessageEditor.module.css';

/** A sent message holds emoji as Discord markup, not picked :token:s. */
const NO_PICKED_EMOJI: ReadonlyMap<string, CustomEmoji> = new Map();

/** A picked custom emoji as the Discord markup a sent message holds (CUSTOM_EMOJI). */
const emojiMarkup = (e: CustomEmoji): string => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;

/** The edit session the editor last took focus for. */
let focusedSession: number | null = null;

/**
 * In-place owner-message editor in the composer's box, with an emoji button and Cancel/Save. Desktop Enter saves, Shift+Enter
 * adds lines, Escape cancels; phone Enter adds lines. Stops row gestures to preserve native editing.
 */
export function MessageEditor(props: { guildId: string }) {
  const action = createAction();
  let input!: DraftFieldHandle;
  let emojiButton!: HTMLButtonElement;
  const [picking, setPicking] = createSignal(false);
  const save = (): void => {
    if (!action.busy()) void action.run(saveEdit);
  };
  const enter = enterToSend(save);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (enter.onKeyDown(e) || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cancelEdit();
  };
  /** Inserts at the caret, replacing any selected text; a pick kept open leaves focus in the picker. */
  const pick = (p: EmojiPick, keep: boolean): void => {
    input.replaceText('custom' in p ? emojiMarkup(p.custom) : p.unicode, undefined, undefined, !keep);
    if (!keep) setPicking(false);
  };
  // New edits focus at text end. Virtual-row restoration restores lost focus without scrolling/caret changes or stealing another field’s focus.
  onMount(() => {
    const session = editSession();
    if (session !== focusedSession) {
      focusedSession = session;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else if (document.activeElement === document.body) input.element.focus({ preventScroll: true });
  });

  return (
    <div class={styles.root} onContextMenu={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()} onTouchMove={(e) => e.stopPropagation()} onTouchEnd={(e) => e.stopPropagation()}>
      <div class={`cp-stroke ${styles.box} ${look.messageBox}`}>
        <EmojiTextField
          ref={(handle) => (input = handle)}
          class={`${styles.input} ${look.messageField}`}
          label="Edit message"
          placeholder=""
          textKey={String(editSession())}
          text={editText}
          setText={setEditText}
          picked={() => NO_PICKED_EMOJI}
          disabled={action.busy()}
          enterkeyhint={enterSends ? 'done' : 'enter'}
          onKeyDown={onKeyDown}
          onBeforeInput={enter.onBeforeInput}
        />
        <button
          ref={emojiButton}
          type="button"
          class={`${styles.iconButton} ${look.boxButton}`}
          aria-label="Add emoji"
          title="Add emoji"
          aria-pressed={picking()}
          disabled={action.busy()}
          onClick={() => setPicking(!picking())}
        >
          <SolidIcon name="emoji" />
        </button>
      </div>
      <Show when={picking()}>
        <EmojiPicker anchor={emojiButton} guildId={props.guildId} onPick={pick} onClose={() => setPicking(false)} />
      </Show>
      <div class={styles.actions}>
        <Show when={!inCompanion}>
          <p class={styles.hint}>escape to cancel{enterSends ? ' • enter to save' : ''}</p>
        </Show>
        <button type="button" class={`cp-button ${styles.action}`} onClick={cancelEdit}>
          Cancel
        </button>
        <button type="button" class={`cp-primary ${styles.action}`} disabled={action.busy()} onClick={save}>
          Save
        </button>
      </div>
      <Show when={action.error()}>
        <p class="cp-error" role="alert">
          {action.error()}
        </p>
      </Show>
    </div>
  );
}
