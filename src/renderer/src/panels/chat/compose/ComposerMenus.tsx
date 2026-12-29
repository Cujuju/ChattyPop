// The composer's typed menus wired to its draft: the `/` command menu, `:name` emoji and `@name` mentions, and the caret they read.
import { Show, createSignal, type Accessor } from "solid-js";
import { startCommand } from '@/state/commandDraft';
import { commandsError, commandsLoading, type MenuItem } from '@/state/commands';
import { customEmojiToken, mentionCandidateToken, setDraftText } from '@/state/composer';
import { channelById, isPrivateThread } from '@/state/directory';
import type { DraftFieldHandle } from '@/ui/DraftField';
import { EmojiSuggest } from '@/ui/EmojiSuggestions';
import { createEmojiSuggest } from '@/ui/typedMenus';
import { CommandMenu } from "./CommandMenu";
import { MentionSuggest } from "./MentionSuggest";
import { fitAbove } from "./popoverRoom";
import { createCommandMenu, createMentionSuggest } from "./textMenus";
import styles from "./Composer.module.css";

/** The three menus for one channel's text field; `input` is unset while a command bar stands in for it. */
export function createComposerMenus(o: {
  channelId: string;
  guildId: string;
  text: Accessor<string>;
  root: () => HTMLElement;
  input: () => DraftFieldHandle;
}) {
  const commandMenu = createCommandMenu({
    channelId: o.channelId,
    guildId: o.guildId,
    text: o.text,
    root: o.root,
    pick: pickMenuItem,
  });
  function pickMenuItem(item: MenuItem): void {
    // ChattyPop's commands and the text built-ins are typed: the name goes in, the message follows.
    if (item.kind === "own" || item.kind === "builtin") {
      setDraftText(
        o.channelId,
        `${item.kind === "own" ? item.prefix : `/${item.command.name}`} `,
      );
      o.input().focus();
      return;
    }
    setDraftText(o.channelId, "");
    startCommand(
      o.channelId,
      item.entry,
      item.kind === "local" ? item.local : undefined,
    );
  }

  // Where the caret is, for `:name` and `@name` suggestions; read on every edit, click and caret move.
  const [caret, setCaret] = createSignal(0);
  const trackCaret = (): void => void setCaret(o.input().selectionStart);
  /** Replaces the typed `from`..`to` with `token` and a space, the caret after it. */
  const replaceTyped = (token: string, from: number, to: number): void => {
    const typed = `${token} `;
    o.input().replaceText(typed, from, to);
    trackCaret();
  };
  const emojiSuggest = createEmojiSuggest({
    where: () => [o.guildId],
    text: o.text,
    caret,
    root: o.root,
    pick: (s, from, to) =>
      replaceTyped(
        "custom" in s ? customEmojiToken(o.channelId, s.custom) : s.unicode,
        from,
        to,
      ),
  });
  const mentionSuggest = createMentionSuggest({
    channelId: o.channelId,
    guildId: o.guildId,
    text: o.text,
    caret,
    root: o.root,
    pick: (c, from, to) =>
      replaceTyped(mentionCandidateToken(o.channelId, c), from, to),
  });
  /** Handles a key while a menu is open; true when one did. */
  const onKey = (e: KeyboardEvent): boolean =>
    commandMenu.onKey(e) || emojiSuggest.onKey(e) || mentionSuggest.onKey(e);
  return {
    commandMenu,
    emojiSuggest,
    mentionSuggest,
    pickMenuItem,
    trackCaret,
    onKey,
  };
}

export type ComposerMenuState = ReturnType<typeof createComposerMenus>;

/** Whichever of the menus is open, above the composer's bar. */
export function ComposerMenus(props: {
  channelId: string;
  menus: ComposerMenuState;
}) {
  const privateThread = (): boolean => {
    const c = channelById(props.channelId);
    return c !== undefined && isPrivateThread(c);
  };
  return (
    <>
      <Show when={props.menus.commandMenu.query() !== null}>
        <CommandMenu
          sections={props.menus.commandMenu.sections()}
          active={props.menus.commandMenu.nav.active()}
          loading={commandsLoading()}
          error={commandsError()}
          onHover={props.menus.commandMenu.nav.setActive}
          onPick={props.menus.pickMenuItem}
        />
      </Show>
      <Show when={props.menus.emojiSuggest.open()}>
        <EmojiSuggest
          ref={fitAbove}
          class={styles.suggest}
          items={props.menus.emojiSuggest.items()}
          query={props.menus.emojiSuggest.query()}
          active={props.menus.emojiSuggest.nav.active()}
          onHover={props.menus.emojiSuggest.nav.setActive}
          onPick={(s) => props.menus.emojiSuggest.pick(s)}
        />
      </Show>
      <Show when={props.menus.mentionSuggest.open()}>
        <MentionSuggest
          items={props.menus.mentionSuggest.items()}
          privateThread={privateThread()}
          active={props.menus.mentionSuggest.nav.active()}
          onHover={props.menus.mentionSuggest.nav.setActive}
          onPick={(c) => props.menus.mentionSuggest.pick(c)}
        />
      </Show>
    </>
  );
}
