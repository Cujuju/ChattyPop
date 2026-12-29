// The draft stash over the box's end: Stash sets the draft aside; stashed drafts peek out from behind the box as a pile
// of sheets, newest in front. A sheet brings its draft back (a draft in the box takes its place); its × throws it away.
import { For, Show, createEffect, createSignal, on } from 'solid-js';
import type { SavedDraft } from '@/state/drafts';
import { dropStashedDraft, stashDraft, stashedDrafts, unstashDraft } from '@/state/draftStash';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import styles from './StashFlag.module.css';

/** Sheets in the pile: three still read as a pile, and each one more lifts the typing line a strip higher. */
const SHEETS_SHOWN = 3;

/** A stashed draft's line: its text's first line, else its files. */
const preview = (d: SavedDraft): string => d.text.trim().split('\n')[0] || `${d.files.length} ${d.files.length === 1 ? 'file' : 'files'}`;
const describe = (d: SavedDraft): string => (d.reply ? `Replying to ${d.reply.author.name}: ${preview(d)}` : preview(d));

/** Keeps focus (and a phone's keyboard) in the text field through the press. */
const keepFocus = (e: MouseEvent): void => e.preventDefault();

export function StashFlag(props: { channelId: string; hasDraft: boolean; onDone: () => void }) {
  let root: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  const count = (): number => stashedDrafts(props.channelId).length;
  const shown = (): readonly SavedDraft[] => stashedDrafts(props.channelId).slice(0, SHEETS_SHOWN);
  /** Back to front, so the newest sheet paints over the rest. */
  const pile = (): SavedDraft[] => [...shown()].reverse();
  const more = (): number => count() - shown().length;
  createEffect(on(() => props.channelId, () => setOpen(false)));
  createEffect(() => {
    if (!more()) setOpen(false);
  });
  createEffect(() => {
    if (!open()) return;
    const away = (e: PointerEvent): void => {
      if (!root?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    onCleanup(() => document.removeEventListener('pointerdown', away));
  });
  const stash = (): void => {
    stashDraft(props.channelId);
    setOpen(false);
    props.onDone();
  };
  const restore = (index: number): void => {
    unstashDraft(props.channelId, index);
    setOpen(false);
    props.onDone();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !open()) return;
    // A used Escape is prevented, so the shortcut dispatcher doesn't also act on it.
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  };
  const drop = (index: () => number) => (
    <button type="button" class={`${styles.drop} ${look.quietButton}`} aria-label="Delete stashed draft" title="Delete stashed draft" onMouseDown={keepFocus} onClick={() => dropStashedDraft(props.channelId, index())}>
      <Icon name="close" class={styles.icon} />
    </button>
  );

  return (
    <Show when={props.hasDraft || count() > 0}>
      <div ref={root} class={styles.root} data-piled={count() > 0} onKeyDown={onKeyDown}>
        <Show when={open()}>
          <div class={`${styles.list} ${look.popover}`} role="group" aria-label="Stashed drafts" onMouseDown={keepFocus}>
            <For each={stashedDrafts(props.channelId)}>
              {(d, i) => (
                <div class={`${styles.item} ${look.option}`}>
                  <button type="button" class={styles.restore} onClick={() => restore(i())}>
                    <span class={`${styles.line} ${look.text}`} data-size="sm">
                      {preview(d)}
                    </span>
                    <Show when={d.reply}>
                      {(m) => (
                        <span class={`${styles.line} ${look.text}`} data-size="xs" data-tone="muted">
                          Replying to {m().author.name}
                        </span>
                      )}
                    </Show>
                  </button>
                  {drop(i)}
                </div>
              )}
            </For>
          </div>
        </Show>
        <div class={styles.actions}>
          <Show when={props.hasDraft}>
            <button type="button" class={`${styles.action} ${look.quietButton} ${look.text}`} data-size="xs" title="Set this draft aside" onMouseDown={keepFocus} onClick={stash}>
              <Icon name="plus" class={styles.icon} />
              Stash
            </button>
          </Show>
          <Show when={more() > 0}>
            <button type="button" class={`${styles.action} ${look.quietButton} ${look.text}`} data-size="xs" aria-haspopup="true" aria-expanded={open()} onClick={() => setOpen((o) => !o)}>
              +{more()} more
            </button>
          </Show>
        </div>
        <Show when={count() > 0}>
          <div class={styles.pile} role="group" aria-label="Stashed drafts">
            <For each={pile()}>
              {(d, j) => {
                /** 0 for the front sheet; also its place in the stash, newest first. */
                const depth = (): number => pile().length - 1 - j();
                return (
                  <div class={`${styles.sheet} ${look.stashSheet}`} data-depth={depth()}>
                    <button type="button" class={`${styles.sheetText} ${look.text}`} data-size="xs" title={describe(d)} aria-label={`Bring back: ${describe(d)}`} onMouseDown={keepFocus} onClick={() => restore(depth())}>
                      <Show when={d.reply}>
                        <Icon name="reply" class={styles.icon} />
                      </Show>
                      <span class={styles.line}>{preview(d)}</span>
                    </button>
                    {drop(depth)}
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}
