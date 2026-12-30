import { composerFocus } from '@/state/composer';
import { editingId } from '@/state/ownMessages';
import { inCompanion } from '@/state/ui';
import type { DraftFieldHandle } from '@/ui/DraftField';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { SHELL_NATIVE_GLOBAL } from '@shared/shell';
import { createEffect, createSignal, on, onMount } from 'solid-js';
import type { PickerTab } from './ExpressionPicker';

/** The phone's rows once its text wraps: past one, its column takes every button whatever the count (Composer.module.css). */
const PHONE_STACKED_ROWS = 2;

/**
 * How many button rows the trailing buttons may wrap into under Send; 1 is the plain row. Desktop: as many button slots
 * as the text's own height holds, so the buttons wrap into room the text made and never make the box taller. Phone: all
 * of them at the first wrap. Latched per row: the wider field a column leaves must not unwrap it, so a row goes only
 * when the draft is shorter than when it came. An empty draft is the plain row.
 */
export function createComposerStack(input: () => DraftFieldHandle, trailing: () => HTMLElement | undefined, text: () => string) {
  const [rows, setRows] = createSignal(1);
  /** The draft length at which each row past the first came. */
  const reached: number[] = [];
  let frame: number | undefined;
  const measure = (): void => {
    frame = undefined;
    const field = input()?.element;
    const column = trailing();
    if (!field?.isConnected || !column) return;
    const length = text().length;
    while (reached.length && (length === 0 || reached[reached.length - 1]! > length)) reached.pop();
    // A one-line field is a button tall (Composer.module.css): a button's slot in the column.
    const slot = parseFloat(getComputedStyle(field).minHeight);
    const gap = parseFloat(getComputedStyle(column).rowGap) || 0;
    const height = field.scrollHeight;
    const fit = length === 0 ? 1 : inCompanion ? (height > slot ? PHONE_STACKED_ROWS : 1) : Math.max(1, Math.floor((height + gap) / (slot + gap)));
    while (reached.length + 1 < fit) reached.push(length);
    setRows(reached.length + 1);
  };
  // The field shows a draft set from outside (a send clearing it, a channel's draft) after this effect runs: measured in
  // the next frame, before it paints, so the height read is the new text's, not the old.
  createEffect(on(text, () => void (frame ??= requestAnimationFrame(measure))));
  onCleanup(() => frame !== undefined && cancelAnimationFrame(frame));
  return rows;
}

/** The host's --cp-keyboard-inset: the iPhone app sets it on <html> as its keyboard moves over the page. */
const KEYBOARD_INSET_PROPERTY = '--cp-keyboard-inset';
/** The inset as the app last set it (inline: where the keyboard ends, not where its easing is); '' until its keyboard first moves, and in a browser, whose keyboard resizes the page instead. */
const publishedKeyboardInset = (): string => document.documentElement.style.getPropertyValue(KEYBOARD_INSET_PROPERTY);

/** In the iPhone app, which sets its global before the page loads: there the keyboard rises over the page. */
const inShellApp = (): boolean => SHELL_NATIVE_GLOBAL in window;

/** How long the app's keyboard may take to announce its rise once the field has focus. None by then (a hardware keyboard): no keyboard is coming. */
const KEYBOARD_ANNOUNCE_MS = 400;

/**
 * Whether a sheet under the app's keyboard may close: the keyboard is up (the page shows the inset the app announced,
 * its easing over), or none was announced within KEYBOARD_ANNOUNCE_MS. Closing mid-rise lets the box's room go at its
 * own pace, off the keyboard's, and the box dips.
 */
export const keyboardHasPlace = (published: number, shown: number, waitedMs: number): boolean =>
  published > 0 ? shown === published : waitedMs >= KEYBOARD_ANNOUNCE_MS;

/** The inset the page shows now, px: eased toward the published one (the host's base.css). */
const shownKeyboardInset = (): number => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(KEYBOARD_INSET_PROPERTY)) || 0;

/**
 * The composer's expression picker: the tab it shows, null while closed. On the phone its sheet takes the keyboard's
 * place, and `yieldToKeyboard` gives the place back as the field takes focus. In the iPhone app the sheet stays under
 * the rising keyboard until it is up (keyboardHasPlace), so the box above holds still; elsewhere it closes at once.
 * `stopYielding`: the field lost focus first, so no keyboard is coming and the sheet stays.
 */
export function createPicker() {
  const [picker, setTab] = createSignal<PickerTab | null>(null);
  let yielding: number | undefined;
  const stopYielding = (): void => {
    if (yielding !== undefined) cancelAnimationFrame(yielding);
    yielding = undefined;
  };
  const setPicker = (tab: PickerTab | null): void => {
    stopYielding();
    setTab(tab);
  };
  const yieldToKeyboard = (): void => {
    if (picker() === null) return;
    if (!inShellApp()) return setPicker(null);
    stopYielding();
    const since = performance.now();
    const check = (): void => {
      if (keyboardHasPlace(parseFloat(publishedKeyboardInset()) || 0, shownKeyboardInset(), performance.now() - since)) return setPicker(null);
      yielding = requestAnimationFrame(check);
    };
    yielding = requestAnimationFrame(check);
  };
  onCleanup(stopYielding);
  return { picker, setPicker, yieldToKeyboard, stopYielding };
}

/** What a composer shows, as its DOM and draft have it now. */
export interface ComposerState {
  /** The field's text and the draft's. */
  field: string;
  draft: string;
  /** Send is drawn; and whether it should be. */
  sendShown: boolean;
  sendDue: boolean;
  /** The field shows its placeholder. */
  placeholder: boolean;
  /** A composition began in the field and has not ended. */
  composing: boolean;
}

/** The phone's diagnostics keep `cp:` mark names up to this long (the companion's timing path); a longer one is dropped. */
export const MARK_NAME_CHARACTERS = 64;
const DESYNC_MARK = 'cp:composer:desync';
const OUTLIVED_MARK = 'cp:composer:outlived-owner';
/** The longest length a mark spells out, so its name stays within MARK_NAME_CHARACTERS. */
const MARK_LENGTH_MAX = 9999;

/**
 * Where the composer's parts disagree (#52), or null while they agree: the field's text against the draft's, Send
 * against whether it is due, the placeholder against an empty draft. `pattern` is the kind of disagreement; `mark`
 * names it for the diagnostics, with the two lengths.
 */
export function composerDesync(s: ComposerState): { pattern: string; mark: string } | null {
  const same = s.field === s.draft;
  if (same && s.sendShown === s.sendDue && s.placeholder === !s.draft) return null;
  const pattern = `eq=${Number(same)} send=${Number(s.sendShown)} due=${Number(s.sendDue)} ph=${Number(s.placeholder)} ime=${Number(s.composing)}`;
  const length = (text: string): number => Math.min(text.length, MARK_LENGTH_MAX);
  return { pattern, mark: `${DESYNC_MARK} f=${length(s.field)} d=${length(s.draft)} ${pattern}` };
}

/**
 * Phone diagnostics for a composer that stops following its field (#52): checked after each edit, one mark per kind of
 * disagreement (composerDesync), and one if its DOM outlives it. Reads the DOM through its own listeners, not through
 * signals: it has to report when the reactive parts have stopped.
 */
export function createComposerWatch(o: { root: () => HTMLElement; input: () => DraftFieldHandle; draft: () => string; sendDue: () => boolean; sendClass: string }): void {
  if (!inCompanion) return;
  onMount(() => {
    const root = o.root();
    let composing = false;
    // Each kind once per composer: an input method's every word is briefly ahead of the draft.
    const marked = new Set<string>();
    let frame: number | undefined;
    const check = (): void => {
      frame = undefined;
      const field = o.input()?.element;
      // A command bar stands in for the field.
      if (!field?.isConnected) return;
      const found = composerDesync({ field: o.input().value, draft: o.draft(), sendShown: root.querySelector(`.${o.sendClass}`) !== null,
        sendDue: o.sendDue(), placeholder: field.dataset['empty'] === 'true', composing });
      if (!found || marked.has(found.pattern)) return;
      marked.add(found.pattern);
      performance.mark(found.mark);
    };
    // After the frame's own handlers and effects, so a healthy edit has settled.
    const later = (): void => void (frame ??= requestAnimationFrame(check));
    const began = (): void => void (composing = true);
    const ended = (): void => { composing = false; later(); };
    root.addEventListener('input', later, true);
    root.addEventListener('compositionstart', began, true);
    root.addEventListener('compositionend', ended, true);
    onCleanup(() => {
      root.removeEventListener('input', later, true);
      root.removeEventListener('compositionstart', began, true);
      root.removeEventListener('compositionend', ended, true);
      if (frame !== undefined) cancelAnimationFrame(frame);
      // Removed with its owner; still in the page a frame later, its DOM was left behind.
      requestAnimationFrame(() => root.isConnected && performance.mark(OUTLIVED_MARK));
    });
  });
}

/** Focuses the field on open (desktop only), returns focus after editing or replying, and closes expression pickers on outside clicks. */
export function createComposerFocus(props: {
  input: () => DraftFieldHandle;
  root: () => HTMLDivElement;
  replyId: () => string | undefined;
  pickerOpen: () => boolean;
  closePicker: () => void;
}) {
  createEffect(on(editingId, (id) => {
    if (id === null) queueMicrotask(() => document.activeElement === document.body && props.input()?.focus());
  }, { defer: true }));
  createEffect(on(props.replyId, (id) => id !== undefined && props.input()?.focus(), { defer: true }));
  createEffect(on(composerFocus, () => props.input()?.focus(), { defer: true }));
  onMount(() => {
    // Phone: focus raises the keyboard, so opening a channel leaves it down until the field is tapped.
    if (!inCompanion) props.input()?.focus();
    const onDown = (e: MouseEvent) => {
      if (props.pickerOpen() && !props.root().contains(e.target as Node)) props.closePicker();
    };
    document.addEventListener('mousedown', onDown);
    onCleanup(() => document.removeEventListener('mousedown', onDown));
  });
}
