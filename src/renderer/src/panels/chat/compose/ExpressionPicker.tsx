import { For, Match, Show, Switch, createSignal, onMount } from 'solid-js';
import { ServerEmojiTab, type EmojiPick } from '@/panels/chat/compose/EmojiTab';
import { loadExpressions } from '@/state/expressions';
import { inCompanion } from '@/state/ui';
import { look } from '@/theme/look';
import { pullToClose } from '@/ui/pullToClose';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import type { Gif } from '@shared/compose';
import { GifTab } from './GifTab';
import { StickerTab } from './StickerTab';
import { PICKER_GRIPS, createPickerResize } from './pickerResize';
import { fitAbove } from './popoverRoom';
import styles from './ExpressionPicker.module.css';
// Keep: emoji sheet diagnostics (#42). Do not remove without the owner's direct permission.
// import { traceOpen } from './sheetTrace';


/** Emoji includes system emoji in its rail; 'system' is retained for older callers. */
export type PickerTab = 'gif' | 'sticker' | 'emoji' | 'system';

/**
 * One composer window for GIFs, stickers and emoji. Omit its header for emoji-only callers such as rule reactions.
 * Desktop: a popover over the box, resized from its top and left edges. Phone: a sheet in the keyboard's place under
 * the box, pulled up by its head to cover the log, and down to close.
 */
export function ExpressionPicker(props: {
  tab: PickerTab;
  header?: boolean;
  guildId: string;
  onTab: (tab: PickerTab) => void;
  onEmoji: (pick: EmojiPick, keep: boolean) => void;
  onSticker: (stickerId: string) => void;
  onGif: (gif: Gif, query: string) => void;
  onClose: () => void;
}) {
  let root!: HTMLDivElement;
  let head!: HTMLDivElement;
  /** Phone: pulled up over the log and the box. */
  const [expanded, setExpanded] = createSignal(false);
  const resize = createPickerResize(() => root);
  /** Lowered, the sheet lies behind a raised keyboard, so a search in use is put down with it. */
  const setSheetExpanded = (on: boolean): void => {
    if (!on && document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) document.activeElement.blur();
    setExpanded(on);
  };

  onMount(() => {
    loadExpressions(props.guildId);
    if (inCompanion) {
      // The head is the grip: the lists under it scroll.
      pullToClose(root, props.onClose, head, { expanded, setExpanded: setSheetExpanded }, head);
      // Keep: emoji sheet diagnostics (#42), off. Do not remove without the owner's direct permission.
      // traceOpen(root);
      return;
    }
    // The popover opens upward from the composer; where less than its full height shows (a short panel), it shrinks to fit.
    fitAbove(root);
  });
  return (
    <div
      ref={root}
      class={inCompanion ? `${styles.sheet} ${look.sheet}` : `${styles.root} ${look.popover}`}
      data-tone={inCompanion ? 'raised' : undefined}
      data-expanded={inCompanion ? expanded() : undefined}
      data-tab={props.tab === 'system' ? 'emoji' : props.tab}
      style={inCompanion ? undefined : resize.style()}
      role="dialog"
      aria-label="Expression picker"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
        }
      }}
      // Phone: a search in use raises the keyboard, and the sheet rises to stay above it.
      onFocusIn={(e) => inCompanion && e.target instanceof HTMLInputElement && setExpanded(true)}
    >
      <div ref={head} class={styles.head}>
        <Show when={inCompanion}>
          <div class={`${styles.grabber} ${look.sheetGrabber}`} aria-hidden="true" />
        </Show>
        <Show when={props.header !== false}>
          <div class={styles.tabs}>
            <SegGroup class={`${styles.segments} ${look.expressionTabs}`} role="radiogroup" ariaLabel="Expression type" value={props.tab === 'system' ? 'emoji' : props.tab} onChange={(v: PickerTab) => props.onTab(v)}>
              <SegButton value="gif" label="GIFs" size="sm" />
              <SegButton value="sticker" label="Stickers" size="sm" />
              <SegButton value="emoji" label="Emoji" size="sm" />
            </SegGroup>
          </div>
        </Show>
      </div>
      <Switch>
        <Match when={props.tab === 'gif'}>
          <GifTab onPick={props.onGif} />
        </Match>
        <Match when={props.tab === 'sticker'}>
          <StickerTab guildId={props.guildId} onPick={props.onSticker} />
        </Match>
        <Match when={props.tab === 'emoji' || props.tab === 'system'}>
          <ServerEmojiTab guildId={props.guildId} onPick={props.onEmoji} />
        </Match>
      </Switch>
      <Show when={!inCompanion}>
        <For each={PICKER_GRIPS}>
          {(edge) => (
            <div class={`${styles.grip} ${look.resizeGrip}`} data-edge={edge} aria-hidden="true" onPointerDown={(e) => resize.startResize(edge, e)} />
          )}
        </For>
      </Show>
    </div>
  );
}
