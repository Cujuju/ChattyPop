// The shared emoji list in an anchored picker, for choosing emoji outside a message box.
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { Show, createUniqueId, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { loadExpressions } from '@/state/expressions';
import { inCompanion } from '@/state/ui';
import { coverOf, setOverlayCover } from '@/state/windows';
import { tokenPx } from '@/ui/format';
import { keepOnScreen } from '@/ui/keepOnScreen';
import { listen } from '@/ui/listen';
import type { OnPick } from './EmojiTab';
import { EmojiList } from './EmojiList';
import { createSheetDrag } from './sheetDrag';
import styles from './ReactionPicker.module.css';

/** Emoji section rail and preview, anchored to a button and kept clear of clipping panels and native Discord; a draggable sheet on the phone. */
export function EmojiPicker(props: {
  anchor: HTMLElement;
  guildId: string;
  onPick: OnPick;
  onClose: () => void;
  /** Where it renders (default: the body). A modal dialog's opener passes the dialog: outside it, the page is inert. */
  mount?: Node;
}) {
  let root!: HTMLDivElement;
  const cover = `emoji-picker-${createUniqueId()}`;
  // Desktop: anchored to its button. The phone's sheet is placed by its CSS (ReactionPicker.module.css).
  const place = (): void => {
    if (!inCompanion) {
      const r = props.anchor.getBoundingClientRect();
      const gap = tokenPx('--cp-space-4');
      keepOnScreen(root, r.left, r.bottom + gap, { x: r.right, y: r.top - gap });
    }
    setOverlayCover(cover, coverOf(root));
  };
  onMount(() => {
    loadExpressions(props.guildId);
    place();
    listen(window, 'resize', place);
    listen(window, 'scroll', (e) => {
      if (!(e.target instanceof Node && root.contains(e.target))) place();
    }, true);
  });
  onCleanup(() => setOverlayCover(cover, null));
  listen(window, 'mousedown', (e) => {
    const target = e.target as Node;
    if (!root.contains(target) && !props.anchor.contains(target)) props.onClose();
  }, true);
  listen(window, 'keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    props.onClose();
  }, true);

  const drag = createSheetDrag(() => props.onClose());

  return (
    <Portal mount={props.mount}>
      <div
        ref={root}
        class={styles.root}
        role="dialog"
        aria-label="Emoji picker"
        data-dragging={drag.pull() > 0}
        style={drag.pull() ? { translate: `0 ${drag.pull()}px` } : undefined}
      >
        <Show when={inCompanion}>
          <div class={styles.handle} aria-hidden="true" {...drag.handle} />
        </Show>
        <EmojiList guildId={props.guildId} onPick={props.onPick} />
      </div>
    </Portal>
  );
}
