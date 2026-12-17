import { For, Match, Show, Switch, createMemo, createSignal, type JSX } from 'solid-js';
import { Icon } from '@/ui/icons';
import type { ContentKind } from '@shared/messageContent';
import type { RulePlaces } from '@shared/rules';
import { EMPTY_PATTERN_SPEC, buildPattern, specProblem, textPatternOrEmpty, type PatternSpec, type TextMatch } from '@shared/keywordPattern';
import { keywordRegex } from '@shared/keywordPattern';
import { errorText } from '@/ui/format';
import { PatternWorkshop } from './workshop/Workshop';
import { PatternTester } from './PatternTester';
import { RemovableChip } from './TermChips';
import styles from './PatternBuilder.module.css';
import chips from './TermChips.module.css';

/** What a rule matches by text: the stored pattern, and the builder rule it came from (null when typed). */
export type MatchValue = TextMatch;

type Mode = 'keywords' | 'builder' | 'guided' | 'regex';
const splitKeywords = (text: string): string[] =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

/** Builds plain, word-list or raw-regex matchers with flags. Shows compiled regex/errors and sample/archive testers. */
export function PatternBuilder(props: {
  value: MatchValue;
  canAskJev: boolean;
  onChange: (v: MatchValue) => void;
  where: RulePlaces;
  contains: ContentKind[] | null;
}) {
  const mode = (): Mode =>
    props.value.workshop
      ? props.value.workshop.manual
        ? 'regex'
        : 'guided'
      : props.value.spec
        ? 'builder'
        : /^\/.+\/[a-z]*$/s.test(props.value.pattern.trim())
          ? 'regex'
          : 'keywords';
  const [editing, setEditing] = createSignal<'guided' | 'regex' | null>(null);
  const drafts = new Map<Mode, MatchValue>();
  const spec = (): PatternSpec => props.value.spec ?? EMPTY_PATTERN_SPEC;
  /** The pattern the rule runs: a builder rule's current output, not its stored copy. */
  const pattern = createMemo(() => textPatternOrEmpty(props.value));
  const compiled = createMemo((): { re: RegExp | null; error: string | null } => {
    if (mode() === 'builder') {
      const problem = specProblem(spec());
      if (problem) return { re: null, error: problem };
    }
    try {
      return { re: props.value.workshop ? null : keywordRegex(pattern()), error: null };
    } catch (err) {
      return { re: null, error: errorText(err) };
    }
  });

  /** Errors wait for input: an untouched builder or empty regex isn't a mistake yet. */
  const shownError = (): string | null => {
    const e = compiled().error;
    if (!e) return null;
    const started = mode() === 'builder' ? [...spec().anyOf, ...spec().allOf, ...spec().noneOf].length > 0 : props.value.pattern.trim() !== '';
    return started ? e : null;
  };

  const setSpec = (patch: Partial<PatternSpec>): void => {
    const next = { ...spec(), ...patch };
    props.onChange({ spec: next, pattern: specProblem(next) ? '' : buildPattern(next) });
  };
  const switchMode = (next: Mode) => {
    drafts.set(mode(), props.value);
    if (next === 'guided' || next === 'regex') {
      setEditing(next);
      return;
    }
    if (next === mode()) return;
    const existing = drafts.get(next);
    if (existing) {
      props.onChange(existing);
      return;
    }
    if (next === 'keywords') props.onChange({ spec: null, pattern: spec().anyOf.join(', ') });
    else setSpec({ anyOf: mode() === 'keywords' ? splitKeywords(props.value.pattern) : [] });
  };

  return (
    <div class={styles.builder}>
      <div class={styles.methods} role="group" aria-label="How to match text">
        <button type="button" aria-pressed={mode() === 'keywords'} onClick={() => switchMode('keywords')}>
          Keywords
        </button>
        <button type="button" aria-pressed={mode() === 'builder'} onClick={() => switchMode('builder')}>
          Word lists
        </button>
        <button type="button" aria-pressed={mode() === 'guided'} onClick={() => switchMode('guided')}>
          <Icon name="apps" />
          {mode() === 'guided' ? 'Edit blocks' : 'Build a pattern'}
        </button>
        <button type="button" aria-pressed={mode() === 'regex'} onClick={() => switchMode('regex')}>
          <Icon name="edit" />
          Edit regex
        </button>
      </div>
      <Show when={editing()}>
        {(editor) => (
          <PatternWorkshop
            canAskJev={props.canAskJev}
            value={drafts.get(editor()) ?? props.value}
            manual={editor() === 'regex'}
            where={props.where}
            contains={props.contains}
            cancel={() => setEditing(null)}
            apply={(v) => {
              drafts.delete('guided');
              drafts.delete('regex');
              props.onChange(v);
              setEditing(null);
            }}
          />
        )}
      </Show>
      <Switch>
        <Match when={mode() === 'keywords'}>
          <input
            class={styles.input}
            type="text"
            aria-label="Keywords"
            placeholder="restock, group buy, gb"
            value={props.value.pattern}
            onInput={(e) => props.onChange({ spec: null, pattern: e.currentTarget.value })}
          />
          <p class="cp-hint">Comma-separated; whole words, any case.</p>
        </Match>
        <Match when={mode() === 'builder'}>
          <TermList label="Contains any of" terms={spec().anyOf} onChange={(anyOf) => setSpec({ anyOf })} placeholder="gb, group buy" />
          <TermList label="…and all of" terms={spec().allOf} onChange={(allOf) => setSpec({ allOf })} placeholder="keyboard" />
          <TermList label="…and none of" terms={spec().noneOf} onChange={(noneOf) => setSpec({ noneOf })} placeholder="sold out, closed" />
          <label class="cp-check">
            <input type="checkbox" checked={spec().wholeWords} onChange={(e) => setSpec({ wholeWords: e.currentTarget.checked })} />
            Whole words only
          </label>
          <label class="cp-check">
            <input type="checkbox" checked={spec().matchCase} onChange={(e) => setSpec({ matchCase: e.currentTarget.checked })} />
            Match case
          </label>
          <p class="cp-hint">Enter or comma adds. * is any letters, ? exactly one.</p>
          <Show when={pattern()}>
            <div class="cp-field">
              <span class="cp-label">Regex</span>
              <code class={styles.code}>{pattern()}</code>
              <button type="button" class={styles.linkButton} onClick={() => switchMode('regex')}>
                Edit as regex
              </button>
            </div>
          </Show>
        </Match>
        <Match when={mode() === 'guided' || mode() === 'regex'}>
          <code class={styles.code}>{pattern()}</code>
          <Show when={props.value.workshop?.filter && props.value.workshop.filter !== 'off'}>
            <span class="cp-hint">Additional filter · {props.value.workshop?.filter}</span>
          </Show>
        </Match>
      </Switch>
      <Show when={shownError()}>
        {(e) => (
          <p class="cp-error" role="alert">
            {e()}
          </p>
        )}
      </Show>
      <Show when={!props.value.workshop}>
        <PatternTester re={compiled().re} pattern={pattern()} where={props.where} contains={props.contains} />
      </Show>
    </div>
  );
}

/** Words or phrases as removable chips, with an input that adds on Enter or a comma (Backspace in an empty input removes the last). */
function TermList(props: { label: string; terms: string[]; onChange: (terms: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = createSignal('');
  const commit = (): void => {
    const added = splitKeywords(draft()).filter((t) => !props.terms.includes(t));
    setDraft('');
    if (added.length) props.onChange([...props.terms, ...added]);
  };
  return (
    <div class="cp-field">
      <span class="cp-label">{props.label}</span>
      <div class={chips.terms}>
        <For each={props.terms}>{(t) => <RemovableChip label={t} onRemove={() => props.onChange(props.terms.filter((x) => x !== t))} />}</For>
        <input
          class={chips.termInput}
          type="text"
          aria-label={props.label}
          placeholder={props.terms.length ? '' : props.placeholder}
          value={draft()}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            if (e.currentTarget.value.includes(',')) commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault(); // Enter adds a term; it must not submit the rule form
              commit();
            } else if (e.key === 'Backspace' && !draft() && props.terms.length) props.onChange(props.terms.slice(0, -1));
          }}
          onBlur={commit}
        />
      </div>
    </div>
  );
}

/** A small link-coloured text button at the start of its column (insert a placeholder, choose an emoji). Other attributes pass through. */
export const LinkButton = (props: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'type'>) => (
  <button type="button" {...props} class={styles.linkButton} />
);
