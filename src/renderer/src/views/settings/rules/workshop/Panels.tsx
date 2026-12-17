import { For, Show } from 'solid-js';
import { connection, named, type Block, type Workshop } from '@shared/guidedPattern';
import { links, type Link } from '@shared/patternCatalog';
import { captures } from '@shared/patternMatch';
import { aiSettings } from '@/state/preferences';
import { JEV_FEATURE_INFO } from '@/views/settings/jevFeatures';
import { Button, Choice, Check, NumberField, Tutor, insert } from './controls';
import { merge } from './editing';
import css from './Workshop.module.css';

type Props = { s: Workshop; change: (patch: Partial<Workshop>) => void };
type Selected = { index: number; select: (i: number) => void; patch: (change: Partial<Block>) => void };

export function Connections(p: Props & Selected & { replace: (parts: Block[], i: number) => void }) {
  const parts = () => p.s.parts;
  const i = () => Math.max(1, p.index);
  const item = () => parts()[i()]!;
  const link = () => connection(item());
  const patch = (change: Partial<Block>) => p.change({ parts: parts().with(i(), { ...item(), ...change }) });
  return (
    <Show when={parts().length > 1} fallback="Highlight another phrase or split your block first.">
      <div class={css.between}>
        <b>Between blocks</b>
        <Button icon="link" onClick={() => p.replace(merge(parts(), i() - 1), i() - 1)}>
          Merge this pair
        </Button>
      </div>
      <div class={css.row}>
        <Choice
          label="Connection"
          items={Object.fromEntries(
            parts()
              .slice(1)
              .map((x, j) => [j + 1, parts()[j]!.text + ' → ' + x.text]),
          )}
          value={String(i())}
          change={(v) => p.select(+v)}
        />
        <Choice<Link>
          label="Spacing or order"
          items={Object.fromEntries(Object.entries(links).map(([key, v]) => [key, v[0]])) as Record<Link, string>}
          value={link()}
          change={(link) => patch({ link })}
        />
        <Show when={link() === 'near'}>
          Max words <NumberField label="Max words" value={item().distance ?? 3} change={(distance) => patch({ distance })} />
        </Show>
      </div>
      <Tutor>{links[link()][2]}</Tutor>
    </Show>
  );
}

export function MessagePanel(p: Props) {
  return (
    <>
      <div class={css.row}>
        <b>Match the message</b>
        <Choice
          label="Message scope"
          items={{ any: 'Anywhere', start: 'Starts with', end: 'Ends with', full: 'Entire message' }}
          value={p.s.scope}
          change={(scope) => p.change({ scope })}
        />
        <Check label="Whole words only" value={p.s.whole} change={(whole) => p.change({ whole })} />
      </div>
      <div class={css.row}>
        <label class={css.stack}>
          Must also contain
          <input placeholder="All phrases, comma separated" value={p.s.require} onInput={(e) => p.change({ require: e.currentTarget.value })} />
        </label>
        <label class={css.stack}>
          Skip if it contains
          <input placeholder="Any phrase, comma separated" value={p.s.exclude} onInput={(e) => p.change({ exclude: e.currentTarget.value })} />
        </label>
      </div>
      <div class={css.row}>
        Combine patterns{' '}
        <Choice
          label="Combine patterns"
          items={{ all: 'Require all', any: 'Accept any' }}
          value={p.s.combine}
          change={(combine) => p.change({ combine })}
        />
      </div>
      <textarea
        aria-label="Other patterns"
        rows={2}
        placeholder="Additional regex patterns, one per line without slashes"
        value={p.s.other}
        onInput={(e) => p.change({ other: e.currentTarget.value })}
      />
      <Tutor>^ marks the start and $ marks the end. Lookarounds check the rest of the message. Open Full regex to see every condition.</Tutor>
    </>
  );
}

export function CapturePanel(p: Props & Selected & { re?: RegExp; preview?: string | null }) {
  let template!: HTMLTextAreaElement;
  const part = () => p.s.parts[p.index]!;
  const keys = () => {
    const groups = p.re ? captures(p.re) : { names: named(p.s.parts), numbers: [] };
    return [...groups.names, ...groups.numbers, 'match'];
  };
  const edit = (template: string) => p.change({ template });
  return (
    <>
      <Show when={!p.s.manual && part()}>
        <b>Remember a value</b>
        <div class={css.row}>
          <Choice
            label="Block to capture"
            value={String(p.index)}
            items={Object.fromEntries(p.s.parts.map((b, i) => [i, b.text]))}
            change={(v) => p.select(+v)}
          />
          <input
            aria-label="Capture name"
            placeholder="Capture name, e.g. price"
            value={part().cap ?? ''}
            onInput={(e) => p.patch({ cap: e.currentTarget.value, anon: false })}
          />
          <Show
            when={!part().cap}
            fallback={
              <Button plain onClick={() => p.patch({ cap: '' })}>
                Remove name
              </Button>
            }
          >
            <Check label="Numbered capture" value={part().anon} change={(anon) => p.patch({ anon })} />
          </Show>
        </div>
      </Show>
      <div class={css.row}>
        Alert template
        <For each={keys()}>{(key) => <Button onClick={() => insert(template, '{' + key + '}', edit)}>{'{' + key + '}'}</Button>}</For>
      </div>
      <textarea
        ref={template}
        aria-label="Alert template"
        rows={2}
        placeholder="Leave blank to show the original message excerpt"
        value={p.s.template}
        onInput={(e) => edit(e.currentTarget.value)}
      />
      <Show when={p.s.template}>
        <output class={css.notice}>
          <b>Alert preview · </b>
          {p.preview || 'Add a matching test message.'}
        </output>
      </Show>
      <Tutor>
        A named group like {'(?<price>…)'} saves what it matches. Same as earlier reuses it. Add an Alerts action to use the template.
      </Tutor>
    </>
  );
}

export function FilterPanel(p: Props & { re?: RegExp }) {
  const filter = () => p.s.filter;
  const names = () => (p.re ? captures(p.re).names : named(p.s.parts));
  return (
    <>
      <b>After the regex matches</b>
      <div class={css.row}>
        <Choice
          label="Filter"
          items={{
            off: 'No additional filter',
            below: 'Number below',
            above: 'Number above',
            date: 'Date within',
            fuzzy: 'Similar spelling',
            meaning: 'Similar meaning',
          }}
          value={filter()}
          change={(filter) => p.change({ filter })}
        />
        <Show when={['below', 'above', 'date'].includes(filter())}>
          <Choice
            label="Filter value"
            items={Object.fromEntries([['', 'First value in message'], ...names().map((n) => [n, n])])}
            value={p.s.field}
            change={(field) => p.change({ field })}
          />
          <Show
            when={filter() === 'date'}
            fallback={<NumberField label="Threshold" value={p.s.amount} change={(amount) => p.change({ amount })} />}
          >
            <NumberField label="Days" value={p.s.days} change={(days) => p.change({ days })} /> days including today
          </Show>
        </Show>
        <Show when={filter() === 'fuzzy'}>
          <input aria-label="Target word" value={p.s.term} onInput={(e) => p.change({ term: e.currentTarget.value })} />
          <Choice
            label="Spelling distance"
            items={{ 1: '1 edit', 2: '2 edits', 3: '3 edits' }}
            value={String(p.s.distance)}
            change={(v) => p.change({ distance: +v })}
          />
        </Show>
        <Show when={filter() === 'meaning'}>
          <input
            aria-label="Meaning"
            placeholder="Describe the topic"
            value={p.s.intent}
            onInput={(e) => p.change({ intent: e.currentTarget.value })}
          />
          <Show when={!aiSettings().jev.topicMeaning}>
            <span class="cp-note">Enable “{JEV_FEATURE_INFO.topicMeaning.label}” in Settings → Jev.</span>
          </Show>
        </Show>
      </div>
      <Tutor>
        {
          {
            off: 'Compare numbers, dates, spelling or meaning.',
            below: 'The number must be strictly below the threshold.',
            above: 'The number must be strictly above the threshold.',
            date: 'Use an ISO date like 2026-12-16.',
            fuzzy: 'An edit adds, removes or replaces one character in a word.',
            meaning: 'Jev checks the topic only when the rule runs. Tests and archive checks show local candidates.',
          }[filter()]
        }{' '}
        Copy regex leaves out filters.
      </Tutor>
    </>
  );
}
