import { For, Show } from 'solid-js';
import { look } from '@/theme/look';
import type { CommandOption } from '@shared/commands';
import { LABEL_TEXT } from './labelText';
import { fitAbove } from './popoverRoom';
import styles from './CommandBar.module.css';

/** A line of the list: a value to pick for the focused option, or an optional option to add. */
export interface PopupLine {
  label: string;
  hint: string | null;
  run: () => void;
}

/** Command option popup lists focused values and unfilled optional fields. At the bar’s end, lists optional fields to add. */
export function CommandPopup(props: {
  listId: string;
  option: CommandOption | undefined;
  lines: PopupLine[];
  active: number;
  status: string | null;
  optional: CommandOption[];
  onHover: (i: number) => void;
  onAdd: (name: string) => void;
}) {
  return (
    // Keeps bar-field focus when tapping suggestions.
    <div ref={fitAbove} class={`${styles.popup} ${look.popover}`} onMouseDown={(e) => e.preventDefault()}>
      <Show
        when={props.option}
        fallback={
          <p class={`${styles.popupHeading} ${look.text}`} {...LABEL_TEXT}>
            Optional
          </p>
        }
      >
        {(o) => (
          <div class={`${styles.popupHead} ${look.popoverHead}`}>
            <span class={look.text} data-tone="primary" data-weight="semibold">
              {o().name}
            </span>
            <span class={`${styles.popupDescription} ${look.text}`} data-tone="muted" data-size="sm">
              {o().description}
            </span>
          </div>
        )}
      </Show>
      <Show when={props.lines.length}>
        <ul id={props.listId} class={styles.popupList} role="listbox" aria-label={props.option ? `${props.option.name} values` : 'Optional options'}>
          <For each={props.lines}>
            {(l, i) => (
              <li
                id={`${props.listId}-${i()}`}
                class={`${styles.popupItem} ${look.listOption}`}
                role="option"
                aria-selected={props.active === i()}
                onMouseEnter={() => props.onHover(i())}
                onClick={() => l.run()}
              >
                <span class={`${styles.popupLabel} ${look.text}`} data-tone="primary">
                  {l.label}
                </span>
                <Show when={l.hint}>
                  {(h) => (
                    <span class={`${styles.popupHint} ${look.text}`} data-tone="muted" data-size="sm">
                      {h()}
                    </span>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.status}>
        {(s) => (
          <p class={`${styles.popupStatus} ${look.text}`} data-tone="muted" data-size="sm">
            {s()}
          </p>
        )}
      </Show>
      <Show when={props.option && props.optional.length}>
        <div class={`${styles.popupOptional} ${look.ruleAbove}`} data-rule="subtle">
          <span class={`${styles.popupHeading} ${look.text}`} {...LABEL_TEXT}>
            Optional
          </span>
          <For each={props.optional}>
            {(o) => (
              <button type="button" class={`${styles.popupChip} ${look.addChip}`} title={o.description} onClick={() => props.onAdd(o.name)}>
                {o.name}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
