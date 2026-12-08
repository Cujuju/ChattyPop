// A text field for message text kept in settings: `:name` suggests emoji as the message box does, emoji show inline.
import { Show, createEffect, createSignal, on } from 'solid-js';
import { customEmojiMarkup, type CustomEmoji } from '@shared/emoji';
import { EmojiTextField, type DraftFieldHandle } from './DraftField';
import { EmojiSuggest } from './EmojiSuggestions';
import { createEmojiSuggest } from './typedMenus';
import styles from './EmojiTextInput.module.css';

/** The text holds emoji as Discord markup, not picked `:token:`s. */
const NO_PICKED_EMOJI: ReadonlyMap<string, CustomEmoji> = new Map();

/**
 * Edits `value`, handing the text to `onCommit` when focus leaves it changed. Custom emoji offered are those sendable in
 * every server of `where` (guild ids; DMs as DM_GUILD_ID).
 */
export function EmojiTextInput(props: {
  id: string;
  label: string;
  value: string;
  onCommit: (text: string) => void;
  where: readonly string[];
  maxLength?: number;
  singleLine?: boolean;
  class?: string;
}) {
  const [text, setText] = createSignal(props.value);
  // A committed value the owner normalized (or changed elsewhere) is shown.
  createEffect(on(() => props.value, (v) => setText(v), { defer: true }));
  const [caret, setCaret] = createSignal(0);
  let input!: DraftFieldHandle;
  let root!: HTMLDivElement;
  const trackCaret = (): void => void setCaret(input.selectionStart);
  const suggest = createEmojiSuggest({
    where: () => props.where,
    text,
    caret,
    root: () => root,
    pick: (s, from, to) => {
      input.replaceText(`${'custom' in s ? customEmojiMarkup(s.custom) : s.unicode} `, from, to);
      trackCaret();
    },
  });
  return (
    <div ref={root} class={`${styles.root} ${props.class ?? ''}`}>
      <EmojiTextField
        ref={(handle) => (input = handle)}
        class="cp-textbox"
        label={props.label}
        placeholder=""
        textKey={props.id}
        text={text}
        setText={setText}
        picked={() => NO_PICKED_EMOJI}
        maxLength={props.maxLength}
        singleLine={props.singleLine}
        onInput={trackCaret}
        onKeyUp={trackCaret}
        onClick={trackCaret}
        onKeyDown={(e) => void suggest.onKey(e)}
        onBlur={() => text() !== props.value && props.onCommit(text())}
      />
      <Show when={suggest.open()}>
        <EmojiSuggest
          class={styles.suggest}
          items={suggest.items()}
          query={suggest.query()}
          active={suggest.nav.active()}
          onHover={suggest.nav.setActive}
          onPick={suggest.pick}
        />
      </Show>
    </div>
  );
}
