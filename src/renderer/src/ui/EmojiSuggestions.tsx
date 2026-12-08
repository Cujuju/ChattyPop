// The `:name` emoji suggestions list; its owner places it (class) and sizes it (ref).
import { For, Show } from 'solid-js';
import type { EmojiSuggestion } from '@/state/expressions';
import { look } from '@/theme/look';
import { EmojiImage } from './AnimatedImage';
import styles from './EmojiSuggestions.module.css';

/** A popover section label (look.text attributes): muted small capitals, as Discord's. */
const LABEL_TEXT = { 'data-tone': 'muted', 'data-size': '2xs', 'data-weight': 'semibold', 'data-tracking': 'label-sm', 'data-case': 'upper' } as const;

/** Emoji matching a typed `:name`: each emoji with its name. Mouse presses keep focus in the text field. */
export function EmojiSuggest(props: {
  items: EmojiSuggestion[];
  query: string;
  active: number;
  onHover: (i: number) => void;
  onPick: (s: EmojiSuggestion) => void;
  class?: string;
  ref?: (el: HTMLDivElement) => void;
}) {
  return (
    <div ref={props.ref} class={`${look.popover} ${props.class ?? ''}`} onMouseDown={(e) => e.preventDefault() /* keep focus (and a phone's keyboard) in the text field */}>
      <p class={`${styles.title} ${look.text}`} {...LABEL_TEXT}>
        Emoji matching :{props.query}
      </p>
      <div role="listbox" aria-label="Emoji">
        <For each={props.items}>
          {(s, i) => (
            <div class={`${styles.item} ${look.listOption}`} role="option" aria-selected={props.active === i()} onMouseEnter={() => props.onHover(i())} onClick={() => props.onPick(s)}>
              <Show when={'custom' in s ? s.custom : null} fallback={<span class={`${styles.glyph} ${look.emojiGlyph}`}>{'unicode' in s ? s.unicode : ''}</span>}>
                {(e) => <EmojiImage class={`${styles.glyph} ${look.emojiGlyph}`} emoji={e()} alt="" loading="lazy" />}
              </Show>
              <span class={look.text} data-tone="primary" data-size="sm">
                :{s.name}:
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
