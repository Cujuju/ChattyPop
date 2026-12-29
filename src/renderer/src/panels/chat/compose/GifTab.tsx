import { PickerSearch } from '@/panels/chat/compose/PickerParts';
import { loaded, searchGifs } from '@/state/expressions';
import { look } from '@/theme/look';
import { errorText } from '@/ui/format';
import { loopWhileLooking } from '@/ui/looking';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import type { Gif } from '@shared/compose';
import { gifPreviewUrl } from '@shared/media';
import { For, Show, createResource, createSignal } from 'solid-js';
import styles from './ExpressionPicker.module.css';

/** Debounce interval for paced Discord GIF searches. */
const SEARCH_DEBOUNCE_MS = 400;

/** Trending GIFs, or GIFs matching the search; clicking one sends it. */
export function GifTab(props: { onPick: (gif: Gif, query: string) => void }) {
  const [typed, setTyped] = createSignal('');
  const [query, setQuery] = createSignal('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const onInput = (v: string): void => {
    setTyped(v);
    clearTimeout(timer);
    timer = setTimeout(() => setQuery(v.trim()), SEARCH_DEBOUNCE_MS);
  };
  // Object source forces empty-query requests for trending GIFs.
  const [gifs] = createResource(() => ({ q: query() }), ({ q }) => searchGifs(q));

  return (
    <>
      <PickerSearch label="Search GIFs" value={typed()} onInput={onInput} />
      <div class={styles.body}>
        <Show when={gifs.error}>
          <p class="cp-error">Couldn't load GIFs: {errorText(gifs.error)}</p>
        </Show>
        <Show when={gifs.loading && !loaded(gifs)}>
          <p class="cp-panel-empty">Loading GIFs…</p>
        </Show>
        <div class={styles.gifGrid} aria-busy={gifs.loading}>
          <For each={loaded(gifs) ?? []}>
            {(g) => (
              <button type="button" class={`${styles.gif} ${look.gifTile}`} aria-label="Send GIF" onClick={() => props.onPick(g, query())}>
                <video class={styles.gifVideo} src={gifPreviewUrl(g.src)} width={g.width} height={g.height} ref={loopWhileLooking} loop muted playsinline preload="auto" />
              </button>
            )}
          </For>
        </div>
        <Show when={!gifs.loading && loaded(gifs)?.length === 0}>
          <p class="cp-panel-empty">No GIFs match “{query()}”.</p>
        </Show>
      </div>
    </>
  );
}
