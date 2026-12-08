// Menus typed into a text field: arrows, Enter and Tab pick; Escape dismisses until the token changes. `:name` emoji is one.
import { createEffect, createMemo, createSignal, on, type Accessor } from 'solid-js';
import { DM_GUILD_ID } from '@shared/discord';
import { EMOJI_SUGGEST_MIN_CHARS, emojiSuggestions, loadExpressions, loadUnicodeEmojiData, type EmojiSuggestion } from '@/state/expressions';
import { createListNav, type ListNav } from './listNav';

export interface TextMenu<T> {
  items: Accessor<T[]>;
  nav: ListNav;
  /** Handles a key while the menu is open; true when it did. */
  onKey(e: KeyboardEvent): boolean;
}

const MENU_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Enter', 'Tab']);

/** A menu whose answer can refresh for an unchanged query: its highlighted row is followed by `key`. */
export interface RefreshedAnswer<T> {
  query: Accessor<unknown>;
  key: (item: T) => string;
}

/**
 * The highlighted row once a list changes: `held` (the row highlighted under the same query) where it is still listed, so
 * Enter picks what is shown; else the top row, as for a new query.
 */
export const activeAfter = <T>(next: readonly T[], held: T | undefined, key: (item: T) => string): number =>
  held === undefined ? 0 : Math.max(0, next.findIndex((item) => key(item) === key(held)));

/** Keyboard picking over `items` while `open`; `root` holds the listbox. */
export function createTextMenu<T>(open: Accessor<boolean>, items: Accessor<T[]>, root: () => HTMLElement, pick: (item: T) => void, dismiss: () => void, refreshed?: RefreshedAnswer<T>): TextMenu<T> {
  const nav = createListNav(() => items().length, {
    onEnter: (i) => items()[i] !== undefined && pick(items()[i]!),
    onEscape: dismiss,
    activeEl: () => root().querySelector('[role="option"][aria-selected="true"]'),
    // Escape closes the menu only, not a surrounding dialog or settings.
    stopPropagation: true,
  });
  createEffect(on([items, () => refreshed?.query()] as const, ([next, query], prev) => {
    const held = refreshed && prev && prev[1] === query ? prev[0][nav.active()] : undefined;
    nav.setActive(refreshed ? activeAfter(next, held, refreshed.key) : 0);
  }));
  const onKey = (e: KeyboardEvent): boolean => {
    if (!open() || e.isComposing || !(e.key === 'Escape' || (items().length && MENU_KEYS.has(e.key)))) return false;
    if (e.key === 'Tab') {
      e.preventDefault();
      const item = items()[nav.active()];
      if (item !== undefined) pick(item);
    } else nav.onKey(e);
    return true;
  };
  return { items, nav, onKey };
}

/** A token being typed at the caret: where its sigil is, and the text after it. */
export interface TypedToken {
  from: number;
  query: string;
}

/** Finds the token before the caret; pattern group 1 supplies the query. Escape suppresses it until the caret leaves. */
export function createTypedToken(pattern: RegExp, text: Accessor<string>, caret: Accessor<number>) {
  const [dismissedAt, setDismissedAt] = createSignal<number | null>(null);
  // Unchanged unless the token is: a caret move within the same text reads nothing again.
  const sameToken = { equals: (a: TypedToken | null, b: TypedToken | null) => a?.from === b?.from && a?.query === b?.query };
  const typed = createMemo((): TypedToken | null => {
    const m = pattern.exec(text().slice(0, caret()));
    return m ? { from: caret() - m[1]!.length - 1, query: m[1]! } : null;
  }, null, sameToken);
  createEffect(on(() => typed() !== null, (open) => !open && setDismissedAt(null)));
  const active = createMemo((): TypedToken | null => (typed() && typed()!.from !== dismissedAt() ? typed() : null), null, sameToken);
  return {
    typed,
    active,
    dismiss: (): void => void setDismissedAt(typed()?.from ?? null),
  };
}

/** A `:name` being typed at the caret. */
const EMOJI_TYPED = new RegExp(`(?:^|\\s):([^\\s:]{${EMOJI_SUGGEST_MIN_CHARS},})$`);

/** Emoji suggestions for a `:name` typed before the caret; custom ones sendable in every server of `where`. Picking replaces the `:name`. */
export function createEmojiSuggest(o: {
  where: Accessor<readonly string[]>;
  text: Accessor<string>;
  caret: Accessor<number>;
  root: () => HTMLElement;
  pick: (s: EmojiSuggestion, from: number, to: number) => void;
}) {
  const token = createTypedToken(EMOJI_TYPED, o.text, o.caret);
  createEffect(
    on(
      () => token.typed() !== null,
      (open) => {
        if (!open) return;
        loadExpressions(o.where()[0] ?? DM_GUILD_ID);
        loadUnicodeEmojiData();
      },
    ),
  );
  const items = createMemo(() => {
    const t = token.active();
    return t ? emojiSuggestions(o.where(), t.query) : [];
  });
  const open = (): boolean => token.active() !== null && items().length > 0;
  const pick = (s: EmojiSuggestion): void => o.pick(s, token.active()!.from, o.caret());
  const menu = createTextMenu(open, items, o.root, pick, token.dismiss);
  return { ...menu, open, pick, query: (): string => token.active()?.query ?? '' };
}
