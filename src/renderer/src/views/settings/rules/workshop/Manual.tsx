import { For, createSignal } from 'solid-js';
import type { Workshop } from '@shared/guidedPattern';
import { Button, Check, insert, Tutor } from './controls';
import css from './Workshop.module.css';

const snippets = [
  ['Digit', '\\d'],
  ['Space', '\\s'],
  ['One or more', '+'],
  ['Optional', '?'],
  ['Either', '|'],
  ['Range', '{4,6}'],
] as const;
const help: Record<string, string> = {
  '\\d': 'One digit from 0 to 9.',
  '\\D': 'One character other than a digit.',
  '\\s': 'One space, tab, line break or other whitespace character.',
  '\\S': 'One character other than whitespace.',
  '\\$': 'A literal dollar sign.',
  '\\w': 'A word character like a letter, digit or underscore.',
  '\\W': 'A character outside the word character set.',
  '\\p{L}': 'A Unicode letter.',
  '\\p{N}': 'A Unicode number.',
  '+': 'Repeat the previous item one or more times.',
  '*': 'Repeat the previous item zero or more times.',
  '?': 'Can make the previous item optional, or shorten a repeat.',
  '|': 'Try the left side or the right side.',
  '^': 'The beginning of the message, or a line in multiline mode.',
  $: 'The end of the message, or a line in multiline mode.',
  '.': 'Any one character except line breaks, unless enabled above.',
};

function lesson(val: string, pos: number) {
  const entries = [...val.matchAll(/\\[dDsSwW$]|\\p\{[LN]\}|\{\d+(?:,\d*)?\}|[+*?^$|.]|[\p{L}\p{N}]+/gu)];
  const piece = entries.find((m) => m.index <= pos && pos < m.index + m[0].length) || entries.find((m) => m.index + m[0].length === pos);
  const w = piece?.[0];
  if (!w) return 'Click a symbol to explore it, or insert a piece below.';
  return w + ' · ' + (help[w] ?? (w.startsWith('{') ? 'Braces set how many times the preceding item repeats.' : 'Match this text directly.'));
}
export function Manual(p: {
  value: NonNullable<Workshop['manual']>;
  change: (v: NonNullable<Workshop['manual']>) => void;
  reload: () => void;
  hasGuided: boolean;
}) {
  let field!: HTMLTextAreaElement;
  const [pos, setPos] = createSignal(0);
  const caret = () => setPos(field.selectionStart);
  const edit = (body: string) => {
    p.change({ ...p.value, body });
    caret();
  };
  return (
    <>
      <textarea
        class={css.code}
        ref={field}
        rows={3}
        aria-label="Regular expression"
        placeholder="Regex without slashes"
        spellcheck={false}
        value={p.value.body}
        onInput={(e) => edit(e.currentTarget.value)}
        onClick={caret}
        onKeyUp={caret}
        onSelect={caret}
      />
      <div class={css.row}>
        <For each={Object.entries({ i: 'Ignore case', u: 'Unicode', m: 'Multiline', s: 'Dot includes newlines' })}>
          {([f, title]) => (
            <Check
              value={p.value.flags.includes(f)}
              label={f + ' · ' + title}
              change={(v) => p.change({ ...p.value, flags: v ? p.value.flags + f : p.value.flags.replace(f, '') })}
            />
          )}
        </For>
        <Button plain icon="refresh" disabled={!p.hasGuided} onClick={p.reload}>
          Use guided version
        </Button>
      </div>
      <Tutor>{lesson(p.value.body, pos())}</Tutor>
      <div class={css.row}>
        <For each={snippets}>
          {([label, v]) => (
            <Button onClick={() => insert(field, v, edit)}>
              {label} <code>{v}</code>
            </Button>
          )}
        </For>
      </div>
    </>
  );
}
