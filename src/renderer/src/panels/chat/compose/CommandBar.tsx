import { For, Show, createEffect, createSignal, createUniqueId, on, onMount } from 'solid-js';
import { addOption, cancelCommand, commandDraft, commandReady, missingOptions, pickOption, removeOption, setCommandTail, setOptionFile, setOptionText, unfinishedOptions } from '@/state/commandDraft';
import { optionalLeft, picksFromList, type FilledOption } from '@/state/commandOptions';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { createListNav } from '@/ui/listNav';
import { OPTION, type CommandOption } from '@shared/commands';
import { CommandPopup, type PopupLine } from './CommandPopup';
import { createOptionSuggestions } from './optionSuggestions';
import styles from './CommandBar.module.css';

/** Slash-command option editor with value suggestions and optional fields. Enter selects or runs; Tab advances; Backspace removes empty optional pills; Escape or × cancels. */
export function CommandBar(props: { channelId: string; guildId: string; busy: boolean; onRun: () => void }) {
  const draft = () => commandDraft(props.channelId)!;
  const optionNamed = (name: string): CommandOption | undefined => draft().entry.options.find((o) => o.name === name);
  const fields = new Map<string, HTMLElement>();
  let tail!: HTMLInputElement;
  const listId = createUniqueId();
  /** The focused pill's option name; null for the field at the bar's end. */
  const [focused, setFocused] = createSignal<string | null>(null);
  const [within, setWithin] = createSignal(false);
  /** An arrow key moved the highlight since the list last changed: Enter and Tab then pick it. */
  const [chose, setChose] = createSignal(false);
  const tailText = (): string => draft().tail;

  const focusedOption = (): CommandOption | undefined => {
    const name = focused();
    return name === null ? undefined : optionNamed(name);
  };
  const textOf = (name: string): string => draft().texts[name] ?? '';
  const isFilled = (name: string): boolean => !!draft().values[name] || !!draft().files[name];
  // A picked value's pill lists everything again when revisited; typing narrows it.
  const query = (): string => {
    const o = focusedOption();
    if (!o) return '';
    const t = textOf(o.name);
    return picksFromList(o) && draft().values[o.name]?.label === t ? '' : t;
  };
  const context = (): string => JSON.stringify(Object.entries(draft().values).flatMap(([name, v]) => (name === focused() ? [] : [[name, v.value]])));
  const suggestions = createOptionSuggestions({ channelId: props.channelId, guildId: props.guildId, option: focusedOption, query, context });
  const optional = (): CommandOption[] => optionalLeft(draft().entry.options, draft().shown, focused() === null ? tailText() : '');

  const focusField = (name: string | null): void => queueMicrotask(() => (name === null ? tail : fields.get(name))?.focus());
  /** The next pill after `name` still empty, else the bar's end. */
  const nextEmpty = (name: string): string | null => draft().shown.slice(draft().shown.indexOf(name) + 1).find((n) => !isFilled(n)) ?? null;
  const pick = (name: string, filled: FilledOption): void => {
    pickOption(props.channelId, name, filled);
    focusField(nextEmpty(name));
  };
  const add = (name: string): void => {
    addOption(props.channelId, name);
    focusField(name);
  };

  const lines = (): PopupLine[] => {
    const name = focused();
    if (name === null) return optional().map((o) => ({ label: o.name, hint: o.description, run: () => add(o.name) }));
    return suggestions.items().map((s) => ({ label: s.label, hint: s.hint, run: () => pick(name, s.filled) }));
  };
  const nav = createListNav(() => lines().length, {
    onEnter: () => undefined,
    onEscape: () => undefined,
    activeEl: () => document.getElementById(`${listId}-${nav.active()}`),
  });
  createEffect(
    on(lines, () => {
      nav.setActive(0);
      setChose(false);
    }),
  );
  const status = (): string | null => {
    const o = focusedOption();
    if (!o) return null;
    if (suggestions.error()) return suggestions.error();
    if (suggestions.pending()) return 'Searching…';
    return (picksFromList(o) || o.autocomplete) && !lines().length ? 'No matches' : null;
  };
  // Open while the bar has the focus; at its end only when there is something to add.
  const popupOpen = (): boolean => within() && (focused() !== null || optional().length > 0);

  const pickActive = (): boolean => {
    const line = lines()[nav.active()];
    line?.run();
    return !!line;
  };
  const runOrAdvance = (): void => {
    if (commandReady(props.channelId)) {
      if (!props.busy) props.onRun();
      return;
    }
    const blocking = new Set([...missingOptions(props.channelId), ...unfinishedOptions(props.channelId)].map((o) => o.name));
    const first = draft().entry.options.find((o) => blocking.has(o.name));
    if (!first) return;
    addOption(props.channelId, first.name);
    focusField(first.name);
  };

  const onKeyDown = (e: KeyboardEvent, name: string | null): void => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const shown = draft().shown;
    const at = name === null ? shown.length : shown.indexOf(name);
    const typed = name === null ? tailText() : textOf(name);
    const o = name === null ? undefined : optionNamed(name);
    // Enter/Tab candidates: highlighted rows, optional names and option values. Unchanged selected values allow Enter to run.
    const listed =
      lines().length > 0 && (chose() || (name === null ? !!typed : !!o && (picksFromList(o) || o.autocomplete) && (!!query() || !isFilled(o.name))));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!lines().length) return;
      nav.onKey(e);
      setChose(true);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!(listed && pickActive())) runOrAdvance();
    } else if (e.key === 'Tab' && !e.shiftKey) {
      if (listed && (chose() || !!typed) && pickActive()) e.preventDefault();
      else if (name !== null) {
        e.preventDefault();
        focusField(shown[at + 1] ?? null);
      }
    } else if (e.key === 'Tab' && e.shiftKey && at > 0) {
      e.preventDefault();
      focusField(shown[at - 1]!);
    } else if (e.key === 'Backspace' && !typed) {
      // Empty pills move focus backward and remove optional options. Empty trailing field with no pills cancels.
      if (name === null && !shown.length) {
        e.preventDefault();
        cancelCommand(props.channelId);
      } else if (at > 0 || (o && !o.required)) {
        e.preventDefault();
        if (o && !o.required) removeOption(props.channelId, o.name);
        focusField(shown[at - 1] ?? null);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelCommand(props.channelId);
    }
  };

  onMount(() => focusField(draft().shown[0] ?? null));

  return (
    // One focus region: the list above holds focusable chips too.
    <div
      class={styles.region}
      onFocusIn={() => setWithin(true)}
      onFocusOut={(e) => !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) && setWithin(false)}
    >
      <Show when={popupOpen()}>
        <CommandPopup
          listId={listId}
          option={focusedOption()}
          lines={lines()}
          active={nav.active()}
          status={status()}
          optional={optional()}
          onHover={nav.setActive}
          onAdd={add}
        />
      </Show>
      <div
        class={`${styles.bar} ${look.commandLine}`}
        onMouseDown={(e) => {
          // Pressing the bar background focuses its trailing field.
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          tail.focus();
        }}
      >
        <span class={`${styles.barName} ${look.commandName}`}>
          /{draft().entry.fullName}
          <button type="button" class={`${styles.clear} ${look.quietButton}`} aria-label="Cancel command" title="Cancel command" onClick={() => cancelCommand(props.channelId)}>
            <Icon name="close" />
          </button>
        </span>
        <For each={draft().shown}>
          {(name) => (
            <Show when={optionNamed(name)}>
              {(o) => (
                <span
                  class={`${styles.pill} ${look.optionPill}`}
                  data-focused={within() && focused() === name}
                  data-state={isFilled(name) ? 'filled' : textOf(name) ? 'invalid' : 'empty'}
                  title={o().description}
                  onMouseDown={(e) => {
                    // Pressing pill labels or edges focuses their field; fields and buttons retain focus.
                    if (e.target instanceof Element && e.target.closest('input, button')) return;
                    e.preventDefault();
                    fields.get(name)?.focus();
                  }}
                >
                  <span class={`${styles.pillName} ${look.text}`} data-tone="muted">
                    {name}
                  </span>
                  <Show
                    when={o().type === OPTION.attachment}
                    fallback={
                      <input
                        ref={(el) => fields.set(name, el)}
                        class={`${styles.pillInput} ${look.inlineField}`}
                        type="text"
                        inputMode={o().type === OPTION.integer ? 'numeric' : o().type === OPTION.number ? 'decimal' : 'text'}
                        enterkeyhint={commandReady(props.channelId) ? 'send' : 'next'}
                        autocomplete="off"
                        role="combobox"
                        aria-label={`${name}: ${o().description}`}
                        aria-required={o().required}
                        aria-invalid={!isFilled(name) && !!textOf(name)}
                        aria-autocomplete="list"
                        aria-expanded={popupOpen() && focused() === name && lines().length > 0}
                        aria-controls={listId}
                        aria-activedescendant={focused() === name && lines().length ? `${listId}-${nav.active()}` : undefined}
                        size={textOf(name).length + 1}
                        value={textOf(name)}
                        disabled={props.busy}
                        onFocus={() => setFocused(name)}
                        onInput={(e) => setOptionText(props.channelId, o(), e.currentTarget.value)}
                        onKeyDown={(e) => onKeyDown(e, name)}
                      />
                    }
                  >
                    <FilePill channelId={props.channelId} name={name} busy={props.busy} ref={(el) => fields.set(name, el)} onFocus={() => setFocused(name)} onKeyDown={(e) => onKeyDown(e, name)} />
                  </Show>
                  <Show when={!o().required}>
                    <button
                      type="button"
                      class={`${styles.pillRemove} ${look.pillClose}`}
                      aria-label={`Remove ${name}`}
                      tabIndex={-1}
                      onClick={() => {
                        removeOption(props.channelId, name);
                        focusField(null);
                      }}
                    >
                      <Icon name="close" />
                    </button>
                  </Show>
                </span>
              )}
            </Show>
          )}
        </For>
        <input
          ref={tail}
          class={`${styles.barTail} ${look.inlineField}`}
          type="text"
          autocomplete="off"
          aria-label="Add an optional option"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={popupOpen() && focused() === null && lines().length > 0}
          aria-controls={listId}
          aria-activedescendant={popupOpen() && focused() === null && lines().length ? `${listId}-${nav.active()}` : undefined}
          placeholder={draft().shown.length ? '' : draft().entry.description}
          enterkeyhint={commandReady(props.channelId) ? 'send' : 'next'}
          value={tailText()}
          disabled={props.busy}
          onFocus={() => setFocused(null)}
          onInput={(e) => setCommandTail(props.channelId, e.currentTarget.value)}
          onKeyDown={(e) => onKeyDown(e, null)}
        />
      </div>
    </div>
  );
}

/** An attachment option's pill: a button that opens the file picker, showing the chosen file's name. */
function FilePill(props: { channelId: string; name: string; busy: boolean; ref: (el: HTMLElement) => void; onFocus: () => void; onKeyDown: (e: KeyboardEvent) => void }) {
  let input!: HTMLInputElement;
  const file = (): File | undefined => commandDraft(props.channelId)?.files[props.name];
  return (
    <>
      <button
        ref={props.ref}
        type="button"
        class={`${styles.pillFile} ${look.fileChoice}`}
        disabled={props.busy}
        onFocus={() => props.onFocus()}
        onKeyDown={(e) => {
          // Enter and Space open the picker, as a button does; Backspace drops the file, then goes back as in an empty pill.
          if (e.key === 'Enter' || e.key === ' ') return;
          if (e.key === 'Backspace' && file()) {
            e.preventDefault();
            setOptionFile(props.channelId, props.name, null);
          } else props.onKeyDown(e);
        }}
        onClick={() => input.click()}
      >
        {file()?.name ?? 'Choose a file'}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(e) => {
          setOptionFile(props.channelId, props.name, e.currentTarget.files?.[0] ?? null);
          e.currentTarget.value = '';
        }}
      />
    </>
  );
}
