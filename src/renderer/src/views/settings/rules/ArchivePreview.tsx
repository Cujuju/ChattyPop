import { For, Show, createSignal, type JSX } from 'solid-js';
import type { RulePreview, RuleSpec } from '@shared/rules';
import { MS_PER_DAY } from '@shared/units';
import { openArchive } from '@/state/archive';
import { rulePreview } from '@/state/rules';
import { createAction } from '@/ui/action';
import { shortDateTime as when } from '@/ui/format';
import styles from './ArchivePreview.module.css';

/** `text` with each [start, end) span marked. */
export function Marked(props: { text: string; marks: readonly (readonly [number, number])[] }): JSX.Element {
  const parts = () => {
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const [start, end] of props.marks) {
      if (start > at) out.push({ text: props.text.slice(at, start), hit: false });
      out.push({ text: props.text.slice(start, end), hit: true });
      at = end;
    }
    if (at < props.text.length) out.push({ text: props.text.slice(at), hit: false });
    return out;
  };
  return <For each={parts()}>{(p) => (p.hit ? <mark>{p.text}</mark> : p.text)}</For>;
}

/** What decides a message; a change to anything else (name, actions) leaves a check current. */
const conditionsKey = (s: RuleSpec): string => JSON.stringify([s.trigger, s.gates, s.match, s.matchAll, s.narrow]);

/** Checks `spec`'s conditions on recent archived messages and lists the newest matches. */
export function ArchivePreview(props: { spec: RuleSpec }) {
  const [preview, setPreview] = createSignal<(RulePreview & { key: string }) | null>(null);
  const action = createAction();
  const { busy, error } = action;

  const check = async (): Promise<void> => {
    const { spec } = props; // the key names the conditions checked, even if editing continues meanwhile
    const key = conditionsKey(spec);
    const result = await action.run(() => rulePreview(spec));
    if (result) setPreview({ ...result, key });
  };

  return (
    <>
      <div class="cp-actions">
        <button type="button" class="pw-button" disabled={busy()} onClick={() => void check()}>
          {busy() ? 'Checking…' : 'Check the archive'}
        </button>
        <Show when={preview() && preview()?.key !== conditionsKey(props.spec)}>
          <span class="cp-hint">Conditions changed since the check.</span>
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
              {p().asked ? `; Jev would be asked about ${p().asked} more` : ''}
              {p().matched + p().asked > p().hits.length ? `. The newest ${p().hits.length} are shown` : ''}.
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
                        {h.jev ? ' · Jev decides' : ''}
                      </span>
                      <span class={styles.previewText}>
                        <Marked text={h.text} marks={h.marks} />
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
