// The Archive's message bar for one channel: the draft, its send paths, keys, focus and picker, with the parts laid out.
import {
  Show,
  createEffect,
} from "solid-js";
import type { EmojiPick } from '@/panels/chat/compose/EmojiTab';
import { commandDraft, runCommand } from '@/state/commandDraft';
import { attachFiles, attachLongPaste, customEmojiToken, draftError, draftFiles, draftText, sendDraft, sendGif, setDraftText, type DraftFileInput } from '@/state/composer';
import { lastEditable, startEdit } from '@/state/ownMessages';
import { cancelReply, replyTarget } from '@/state/reply';
import { scheduleDraft, scheduledTime, schedulingBusy } from '@/state/scheduledMessages';
import { inCompanion } from '@/state/ui';
import { look } from '@/theme/look';
import { createAction } from '@/ui/action';
import { DraftField, type DraftFieldHandle } from '@/ui/DraftField';
import { enterSends, enterToSend } from '@/ui/enterToSend';
import { SolidIcon } from '@/ui/solidIcons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import type { Gif } from '@shared/compose';
import { AttachButtons } from "./AttachButtons";
import { AttachedFiles } from "./AttachedFiles";
import { CommandRow } from "./CommandRow";
import { ComposerMenus, createComposerMenus } from "./ComposerMenus";
import { ExpressionPicker, type PickerTab } from "./ExpressionPicker";
import { PickerButtons } from "./PickerButtons";
import { ReplyBar } from "./ReplyBar";
import { ScheduleBand, ScheduleDialogs, ScheduledButton } from "./ScheduleControls";
import { StashFlag } from "./StashFlag";
import { createComposerFocus, createComposerStack, createComposerWatch, createPicker } from "./composerEffects";
import styles from "./Composer.module.css";

export interface ComposerProps {
  channelId: string;
  guildId: string;
  /** The channel as Discord names it (`#general`, `@Ann`): the empty field's placeholder; its label reads "Message …". */
  target: string;
  /** The composer's root element, for a parent that measures it. */
  ref?: (el: HTMLDivElement) => void;
  /** The Archive view's room for the phone's expression sheet (ChatFooterProps.holdSheetPlace). */
  holdSheetPlace?: (held: boolean) => void;
}

/** Channel composer with replies, attachments, expressions, typed menus and the draft stash. Desktop Enter sends; phone Enter inserts a line. Empty-field Up edits the owner’s last message. */
export function Composer(props: ComposerProps) {
  const action = createAction();
  const { picker, setPicker, yieldToKeyboard, stopYielding } = createPicker();
  // Phone: while the sheet is open the view holds the box and the log above it, in the keyboard's place.
  createEffect(() => props.holdSheetPlace?.(inCompanion && picker() !== null));
  onCleanup(() => props.holdSheetPlace?.(false));
  let root!: HTMLDivElement;
  let input!: DraftFieldHandle;
  let trailing: HTMLDivElement | undefined;

  const reply = () => {
    const t = replyTarget();
    return t && t.channelId === props.channelId ? t : null;
  };
  /** The picker buttons' open and close. Phone: the picker takes the keyboard's place, so the two trade: opening puts the keyboard away, closing brings it back (the field's focus closes the picker). */
  const switchPicker = (tab: PickerTab | null): void => {
    if (!inCompanion) return setPicker(tab);
    if (!tab) return input.focus();
    // Opened first: the view notes the keyboard's height before the blur lowers it.
    setPicker(tab);
    input.blur();
  };
  /** A pick that ends the picking closes the picker. Phone: the field's focus, which follows, does. */
  const closeAfterPick = (): void => {
    if (!inCompanion) setPicker(null);
  };
  const text = (): string => draftText(props.channelId);
  const canSend = (): boolean =>
    !!text().trim() || draftFiles(props.channelId).length > 0;
  /** Whether Send shows. Desktop: only for what Enter doesn't send, files and a scheduled time. Phone: whenever there is something to send. */
  const sendDue = (): boolean =>
    enterSends ? draftFiles(props.channelId).length > 0 || !!scheduledTime(props.channelId) : canSend();

  const attach = (files: DraftFileInput[]): void => {
    if (files.length) attachFiles(props.channelId, files);
  };
  const error = (): string | null =>
    action.error() ?? draftError(props.channelId);
  // The draft goes to the outbox at once (shown pending in the log), so the field is free for the next message.
  const send = (stickerId: string | null = null): void => {
    if (schedulingBusy(props.channelId)) return;
    if (!stickerId && !canSend()) return;
    if (scheduledTime(props.channelId)) void action.run(() => scheduleDraft(props.channelId, stickerId));
    else sendDraft(props.channelId, stickerId);
    input.focus();
  };
  /** Puts `s` at the caret and returns focus to the field; `refocus` false leaves focus where it is. */
  const insert = (s: string, refocus = true): void => {
    input.replaceText(s, undefined, undefined, refocus);
  };
  const onEmoji = (pick: EmojiPick, keep: boolean): void => {
    insert(
      "unicode" in pick
        ? pick.unicode
        : customEmojiToken(props.channelId, pick.custom),
      // Phone: the field's focus closes the picker, so a pick that keeps it open leaves focus in it.
      !(inCompanion && keep),
    );
    if (!keep) closeAfterPick();
  };
  const onSticker = (stickerId: string): void => {
    closeAfterPick();
    send(stickerId);
  };
  const onGif = (gif: Gif, query: string): void => {
    closeAfterPick();
    if (scheduledTime(props.channelId)) insert(gif.url);
    else sendGif(props.channelId, gif, query);
    input.focus();
  };
  const menus = createComposerMenus({
    channelId: props.channelId,
    guildId: props.guildId,
    text,
    root: () => root,
    input: () => input,
  });
  const run = (): void => {
    if (scheduledTime(props.channelId)) {
      action.setError('Cancel the scheduled draft before running an app command.'); return;
    }
    void action.run(() => runCommand(props.channelId, props.guildId)).then(() => input?.focus());
  };

  const stackRows = createComposerStack(() => input, () => trailing, text);

  const enter = enterToSend(() => send());
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (menus.onKey(e) || enter.onKeyDown(e)) return;
    if (e.key === "Escape") {
      // A used Escape is prevented, so the shortcut dispatcher doesn't also blur the field (#305).
      if (picker()) setPicker(null);
      else if (reply()) cancelReply();
      else return;
      e.preventDefault();
    } else if (
      e.key === "ArrowUp" &&
      !text() &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      const last = lastEditable(props.channelId);
      if (!last) return;
      e.preventDefault();
      startEdit(last);
    }
  };
  createComposerFocus({ input: () => input, root: () => root, replyId: () => reply()?.id,
    pickerOpen: () => !!picker(), closePicker: () => setPicker(null) });
  createComposerWatch({ root: () => root, input: () => input, draft: text, sendDue, sendClass: styles.sendButton! });

  return (
    <div
      ref={(el) => {
        root = el;
        props.ref?.(el);
      }}
      class={styles.root}
    >
      <Show when={picker()}>
        {(tab) => (
          <ExpressionPicker
            tab={tab()}
            guildId={props.guildId}
            onTab={setPicker}
            onEmoji={onEmoji}
            onSticker={onSticker}
            onGif={onGif}
            onClose={() => {
              setPicker(null);
              // Phone: a sheet pulled down leaves the keyboard down too.
              if (!inCompanion) input.focus();
            }}
          />
        )}
      </Show>
      <ComposerMenus channelId={props.channelId} menus={menus} />
      {/* The glass lies under the bar alone: the box, with the reply bar joined inside its edge. */}
      <div class={`${styles.bar} ${look.frost}`}>
        <Show when={!commandDraft(props.channelId)}>
          <StashFlag channelId={props.channelId} hasDraft={canSend()} onDone={() => input.focus()} />
        </Show>
        <div class={`cp-stroke ${styles.box} ${look.messageBox}`}>
          <ScheduleBand channelId={props.channelId} />
          <Show when={reply()}>{(t) => <ReplyBar target={t()} />}</Show>
          <AttachedFiles channelId={props.channelId} />
          <Show
            when={!commandDraft(props.channelId)}
            fallback={
              <CommandRow
                channelId={props.channelId}
                guildId={props.guildId}
                busy={action.busy()}
                onRun={run}
              />
            }
          >
            <div class={styles.row} data-stacked={stackRows() > 1} style={{ "--stack-rows": String(stackRows()) }}>
              <AttachButtons
                channelId={props.channelId}
                hasText={!!text()}
                onFiles={attach}
                onSend={() => send()}
                onApps={() => {
                  // The `/` menu opens on a lone slash, as typing one does.
                  setDraftText(props.channelId, "/");
                  input.focus();
                }}
              />
              <DraftField
                channelId={props.channelId}
                ref={(field) => { input = field; }}
                class={`${styles.input} ${look.messageField}`}
                disabled={schedulingBusy(props.channelId)}
                placeholder={props.target}
                label={`Message ${props.target}`}
                enterkeyhint={enterSends ? "send" : "enter"}
                onInput={menus.trackCaret}
                onBeforeInput={enter.onBeforeInput}
                // Phone: the keyboard comes back for the field, into the place the picker holds.
                onFocus={() => inCompanion && yieldToKeyboard()}
                onBlur={stopYielding}
                onKeyDown={onKeyDown}
                onKeyUp={menus.trackCaret}
                onClick={menus.trackCaret}
                onPaste={(e) => {
                  const files = [...(e.clipboardData?.files ?? [])];
                  // Text too long for the field goes as message.txt, not cut off at maxLength.
                  if (!files.length) return void attachLongPaste(props.channelId, e, input);
                  e.preventDefault();
                  attach(files);
                }}
                onDrop={(e) => {
                  const files = [...(e.dataTransfer?.files ?? [])];
                  if (!files.length) return;
                  e.preventDefault();
                  attach(files);
                }}
              />
              {/* Send first: the row lays these out from its right end, and a wrap reads them down from Send. */}
              <div ref={trailing} class={styles.trailing}>
                <Show when={sendDue()}>
                  <button
                    type="button"
                    class={`${styles.sendButton} ${look.sendButton}`}
                    aria-label={scheduledTime(props.channelId) ? "Schedule message" : "Send"}
                    title={scheduledTime(props.channelId) ? "Schedule message" : "Send"}
                    disabled={!canSend() || schedulingBusy(props.channelId)}
                    onClick={() => send()}
                  >
                    <SolidIcon name={scheduledTime(props.channelId) ? "clock" : "send"} />
                  </button>
                </Show>
                <PickerButtons picker={picker()} onPicker={switchPicker} />
                <ScheduledButton channelId={props.channelId} />
              </div>
            </div>
          </Show>
        </div>
      </div>
      <ScheduleDialogs channelId={props.channelId} />
      <Show when={error()}>
        <p class="cp-error" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  );
}
