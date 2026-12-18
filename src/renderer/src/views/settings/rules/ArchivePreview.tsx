import { For, Show, createSignal, type JSX } from 'solid-js';
import type { ContentKind } from '@shared/messageContent';
import type { PreviewProps } from '@cujuju/solidjs-pattern-workshop';
import { matchRanges } from '@cujuju/solidjs-pattern-workshop/engine';
import type { PatternPreview, RulePlaces } from '@shared/rules';
import { MS_PER_DAY } from '@shared/units';
import { openArchive } from '@/state/archive';
import { patternPreview } from '@/state/rules';
import { createAction } from '@/ui/action';
import { shortDateTime as when } from '@/ui/format';
import styles from './ArchivePreview.module.css';

/** Highlights drawn per text at most; beyond it the rest shows plain. */
const MAX_HIGHLIGHTS = 50;

/** `text` with each match of `re` marked. */
function Highlighted(props: { re: RegExp; text: string }): JSX.Element {
  const parts = () => {
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const [start, end] of matchRanges(props.re, props.text, MAX_HIGHLIGHTS)) {
      if (start > at) out.push({ text: props.text.slice(at, start), hit: false });
      out.push({ text: props.text.slice(start, end), hit: true });
      at = end;
    }
    if (at < props.text.length) out.push({ text: props.text.slice(at), hit: false });
    return out;
  };
  return <For each={parts()}>{(p) => (p.hit ? <mark class="pw-builder-hit">{p.text}</mark> : p.text)}</For>;
}

export function ArchivePreview(props: PreviewProps & {
  where: RulePlaces;
  contains: ContentKind[] | null;
}) {
  const [preview, setPreview] = createSignal<(PatternPreview & { key: string; re: RegExp }) | null>(null);
  const action = createAction();
  const { busy, error } = action;

  const signature = () => JSON.stringify([props.value, props.where, props.contains]);
  const check = async (): Promise<void> => {
    const { value, prepared, where, contains } = props;
    const key = signature();
    const result = await action.run(() => patternPreview(value, where, contains));
    if (result) setPreview({ ...result, key, re: prepared.re });
  };

  return (
    <>
      <Show when={props.value.workshop?.filter === 'meaning'}>
        <p class="cp-hint">Archive results show local candidates. Jev checks meaning when the rule runs.</p>
      </Show>
      <div class="cp-actions">
        <button type="button" class="pw-button" disabled={busy()} onClick={() => void check()}>
          {busy() ? 'Checking…' : 'Check the archive'}
        </button>
        <Show when={preview() && preview()?.key !== signature()}>
          <span class="cp-hint">Pattern changed since the check.</span>
        </Show>
      </div>
      <Show when={error()}>
        <p class="cp-error" role="alert">
          {error()}
        </p>
      </Show>
      <Show when={preview()}>
        {(p) => (
          <div class="cp-field">
            <p class="cp-hint">
              {p().matched} of {p().scanned} messages from the last {Math.round((Date.now() - p().sinceTs) / MS_PER_DAY)} days match
              {p().matched > p().hits.length ? `; the newest ${p().hits.length} are shown` : ''}.
            </p>
            <ul class={styles.previewList}>
              <For each={p().hits}>
                {(h) => (
                  <li>
                    <button
                      type="button"
                      class={styles.previewHit}
                      title="Show in the Archive"
                      onClick={() => void openArchive(h.channelId, h.messageId)}
                    >
                      <span class={styles.previewMeta}>
                        {h.authorName} · #{h.channelName} · {when(h.ts)}
                      </span>
                      <span class={styles.previewText}>
                        <Highlighted re={p().re} text={h.text} />
                      </span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </Show>
    </>
  );
}
