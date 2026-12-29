// The attach sheet's grid, as Discord's: the camera first, then recent photos and videos, newest first, picked in order.
import { photoThumbUrl } from '@/phone/photoLibrary';
import { look } from '@/theme/look';
import { SolidIcon } from '@/ui/solidIcons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { For, Show, createEffect, createSignal, onMount } from 'solid-js';
import { assetLabel, durationText } from './attachChoices';
import { FIRST_VISIBLE_THUMBS, canList, type MediaLibrary } from './mediaLibrary';
import styles from './AttachSheet.module.css';

/** Cells per grid row: four, as the owner asked, smaller than Photos' three so more of the library shows at once. */
export const GRID_COLUMNS = 4;
/** The first successful image load is the sheet's first-thumbnail milestone. */
const FIRST_PAINTED_THUMB = 1;
/** Last usable measurement survives sheet closes, for this page session. */
let lastThumbPx = 0;

export interface MediaGridProps {
  /** Shows the camera cell; `onCamera` opens it. */
  camera: boolean;
  onCamera: () => void;
  /** The library, when the app lists it. */
  library: MediaLibrary | null;
  /** Picked ids, in the order picked. */
  picked: readonly string[];
  onToggle: (id: string) => void;
  /** A long press: opens the item's file sheet. */
  onFile: (id: string) => void;
  /** The id being read for sending, if any. */
  busyId: string | null;
  /** The grid, which scrolls. */
  ref?: (el: HTMLDivElement) => void;
}

export function MediaGrid(props: MediaGridProps) {
  let grid!: HTMLDivElement;
  const [thumbPx, setThumbPx] = createSignal(lastThumbPx);
  const [settled, setSettled] = createSignal<ReadonlySet<string>>(new Set());
  const painted = new Set<string>();
  onMount(() => {
    const measure = new ResizeObserver(() => {
      if (!grid.clientWidth) return;
      lastThumbPx = Math.ceil((grid.clientWidth / GRID_COLUMNS) * devicePixelRatio);
      setThumbPx(lastThumbPx);
    });
    measure.observe(grid);
    onCleanup(() => measure.disconnect());
  });
  createEffect(() => {
    const first = props.library?.assets().slice(0, FIRST_VISIBLE_THUMBS) ?? [];
    if (!first.length || !first.every((a) => settled().has(a.id))) return;
    props.library?.firstPaint();
  });
  const thumbSettled = (id: string, loaded: boolean): void => {
    if (loaded && !painted.has(id)) {
      painted.add(id);
      if (painted.size === FIRST_PAINTED_THUMB) performance.mark('cp:sheet:first-thumb-painted');
      if (painted.size === FIRST_VISIBLE_THUMBS) performance.mark('cp:sheet:visible-thumbs-painted');
    }
    setSettled((ids) => ids.has(id) ? ids : new Set([...ids, id]));
  };
  // Within a screen of the end, the next page loads.
  const onScroll = (): void => {
    if (grid.scrollHeight - (grid.scrollTop + grid.clientHeight) <= grid.clientHeight) void props.library?.more();
  };
  const order = (id: string): number => props.picked.indexOf(id) + 1;
  /** The first row's end cells carry the grid's rounder outer corners; the camera, when shown, is cell 0. */
  const corner = (cell: number): 'top-start' | 'top-end' | undefined =>
    cell === 0 ? 'top-start' : cell === GRID_COLUMNS - 1 ? 'top-end' : undefined;
  const firstAsset = (): number => (props.camera ? 1 : 0);

  return (
    <div
      ref={(el) => {
        grid = el;
        props.ref?.(el);
      }}
      class={styles.grid} onScroll={onScroll}>
      <Show when={props.library?.access() === 'limited'}>
        <p class={`${styles.gridNote} ${look.text}`} data-size="sm" data-tone="secondary">
          ChattyPop can see only the photos you chose.{' '}
          <button type="button" class={look.link} onClick={() => void props.library?.manage()}>
            Manage
          </button>
        </p>
      </Show>
      <Show when={props.library?.access() === 'denied'}>
        <p class={`${styles.gridNote} ${look.text}`} data-size="sm" data-tone="secondary">
          To show your photos here, allow ChattyPop in iOS Settings → Privacy & Security → Photos.
        </p>
      </Show>
      <Show when={props.library?.error()}>
        {(err) => (
          <p class={`${styles.gridNote} cp-error`} role="alert">
            {err()}
          </p>
        )}
      </Show>
      <Show when={props.camera}>
        <button type="button" class={`${styles.cell} ${look.mediaCell}`} data-corner={corner(0)} aria-label="Camera" title="Camera" onClick={() => props.onCamera()}>
          <SolidIcon name="camera" class={styles.cellIcon} />
        </button>
      </Show>
      <Show when={thumbPx() && canList(props.library?.access() ?? null)}>
        <For each={props.library?.assets()}>
          {(a, i) => (
            <button
              type="button"
              class={`${styles.cell} ${look.mediaCell}`}
              data-corner={corner(firstAsset() + i())}
              aria-label={assetLabel(a)}
              aria-pressed={order(a.id) > 0}
              data-state={props.busyId === a.id ? 'busy' : undefined}
              disabled={props.busyId !== null}
              // A long press (contextmenu) opens the file sheet; handling it keeps the release from also toggling.
              onContextMenu={(e) => {
                e.preventDefault();
                props.onFile(a.id);
              }}
              onClick={() => props.onToggle(a.id)}
            >
              <Thumb src={photoThumbUrl(a.id, thumbPx())} eager={i() < FIRST_VISIBLE_THUMBS} onSettled={(loaded) => thumbSettled(a.id, loaded)} />
              {/* Only a picked cell carries a mark: a check. */}
              <Show when={order(a.id) > 0}>
                <span class={`${styles.pickMark} ${look.pickMark}`} aria-hidden="true">
                  <SolidIcon name="check" class={styles.pickIcon} />
                </span>
              </Show>
              <Show when={a.kind === 'video'}>
                <span class={`${styles.duration} ${look.durationBadge}`} aria-hidden="true">
                  {durationText(a.duration)}
                </span>
              </Show>
            </button>
          )}
        </For>
      </Show>
    </div>
  );
}

/** A cell's picture, faded in once loaded so it never pops in over the cell's ground. */
function Thumb(props: { src: string; eager: boolean; onSettled: (loaded: boolean) => void }) {
  const [loaded, setLoaded] = createSignal(false);
  return (
    <img
      class={`${styles.thumb} ${look.mediaThumb}`}
      data-loaded={loaded()}
      src={props.src}
      alt=""
      draggable={false}
      loading={props.eager ? 'eager' : 'lazy'}
      decoding="async"
      onLoad={() => {
        setLoaded(true);
        props.onSettled(true);
      }}
      onError={() => props.onSettled(false)}
    />
  );
}
