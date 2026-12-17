import { createMemo, createSignal, For, Index, Show } from 'solid-js';
import { guidedSource, type Workshop } from '@shared/guidedPattern';
import type { PreparedText } from '@shared/patternMatch';
import { Button } from './controls';
import type { Example } from './examples';
import { tone } from './Flow';
import css from './Tests.module.css';
import shared from './Workshop.module.css';

function painter(s: Workshop) {
  if (s.manual || s.other.trim()) return null;
  try {
    return new RegExp(guidedSource(s, true), s.flags + 'd');
  } catch {
    return null;
  }
}
function segments(text: string, match: RegExpExecArray | null, paint: RegExp | null, s: Workshop) {
  if (!match) return [{ text, color: '' }];
  const groups = paint?.exec(text)?.indices?.groups;
  const parts: { text: string; color: string }[] = [];
  let cursor = 0;
  for (const [i, b] of s.parts.entries()) {
    const range = groups?.['cpBlock' + i];
    if (!range) continue;
    parts.push({ text: text.slice(cursor, range[0]), color: '' }, { text: text.slice(range[0], range[1]), color: tone(b, i) });
    cursor = range[1];
  }
  if (!parts.length) {
    parts.push({ text: text.slice(0, match.index), color: '' }, { text: match[0], color: 'blue' });
    cursor = match.index + match[0].length;
  }
  return [...parts, { text: text.slice(cursor), color: '' }];
}

export function Tests(p: { s: Workshop; pattern?: PreparedText; examples: Example[]; set: (rows: Example[]) => void }) {
  const [editing, setEditing] = createSignal(-1);
  const paint = createMemo(() => painter(p.s));
  const results = createMemo(() =>
    p.examples.map(([t, yes]) => {
      const result = p.pattern?.check(t);
      const pending = !!p.pattern?.intent && result?.reason === null;
      const ok = !!result && !pending && yes === !result.reason;
      const label = !result
        ? '—'
        : pending
          ? 'Needs Jev'
          : !result.reason
            ? 'Matches'
            : result.reason === 'No match'
              ? 'Skipped'
              : result.reason;
      return { ok, label, segments: segments(t, result?.match ?? null, paint(), p.s) };
    }),
  );
  const edit = (i: number) => {
    setEditing(i);
    queueMicrotask(() => document.getElementById('example-' + i)?.focus());
  };
  return (
    <div class={css.tests}>
      <div class={shared.between}>
        <b>Test your rule</b>
        <span role="status">
          <For each={results()}>{(r) => <i data-ok={r.ok} />}</For> {results().filter((r) => r.ok).length} of {results().length} as expected
        </span>
      </div>
      <Index each={p.examples}>
        {(row, i) => (
          <div class={css.test}>
            <Button plain icon="swap" onClick={() => p.set(p.examples.with(i, [row()[0], !row()[1]]))}>
              {row()[1] ? 'Should match' : 'Should skip'}
            </Button>
            <Show
              when={editing() === i}
              fallback={
                <button type="button" class={css.sample} aria-label={'Edit example ' + (i + 1)} onClick={() => edit(i)}>
                  <For each={results()[i]?.segments}>
                    {(part) => (
                      <Show when={part.color} fallback={part.text}>
                        <mark data-tone={part.color}>{part.text}</mark>
                      </Show>
                    )}
                  </For>
                  {!row()[0] ? 'Enter a message…' : ''}
                </button>
              }
            >
              <textarea
                rows={1}
                id={'example-' + i}
                aria-label={'Example ' + (i + 1)}
                value={row()[0]}
                onInput={(e) => p.set(p.examples.with(i, [e.currentTarget.value, row()[1]]))}
                onBlur={() => setEditing(-1)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
              />
            </Show>
            <span data-ok={results()[i]?.ok}>{results()[i]?.label}</span>
            <Button plain icon="close" label={'Remove example ' + (i + 1)} onClick={() => p.set(p.examples.toSpliced(i, 1))} />
          </div>
        )}
      </Index>
      <Button
        plain
        icon="plus"
        onClick={() => {
          const i = p.examples.length;
          p.set([...p.examples, ['', true]]);
          edit(i);
        }}
      >
        Add example
      </Button>
    </div>
  );
}
