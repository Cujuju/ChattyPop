// The Conditions card's Test it: a typed message against the text matches, and the archive against every condition.
import { Show, createSignal } from 'solid-js';
import type { RuleSpec } from '@shared/rules';
import { ArchivePreview, Marked } from './ArchivePreview';
import { LinkButton } from './LinkButton';
import { trySample } from './ruleSample';
import styles from './Rules.module.css';
import previewStyles from './ArchivePreview.module.css';

export function RuleTester(props: { spec: RuleSpec }) {
  const [open, setOpen] = createSignal(false);
  const [sample, setSample] = createSignal('');
  const result = () => trySample(props.spec, sample());
  return (
    <div class={styles.tester}>
      <Show
        when={open()}
        fallback={
          <LinkButton onClick={() => setOpen(true)}>Test it</LinkButton>
        }
      >
        <label class="cp-field">
          <span class="cp-label">Try a message</span>
          <textarea
            class={styles.textarea}
            rows={2}
            placeholder="Paste or type a message to test"
            value={sample()}
            onInput={(e) => setSample(e.currentTarget.value)}
          />
        </label>
        <Show when={sample()}>
          <p class={previewStyles.previewText} aria-live="polite">
            <Marked text={sample()} marks={result().marks} />
          </p>
          <p class="cp-hint">{result().summary}</p>
        </Show>
        <ArchivePreview spec={props.spec} />
      </Show>
    </div>
  );
}
