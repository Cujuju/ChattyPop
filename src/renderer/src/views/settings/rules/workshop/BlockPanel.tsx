import { createSignal, For, Show } from 'solid-js';
import { catalog, type Kind } from '@shared/patternCatalog';
import { named, type Block } from '@shared/guidedPattern';
import { RemovableChip } from '../TermChips';
import { Button, Check, Choice, NumberField, Tutor } from './controls';
import { split, merge, ungroup } from './editing';
import css from './Workshop.module.css';

const entries = [
  ['Text', 'fixed list except word words starts ends contains letters upper lower chars unicode emoji'],
  ['Numbers and money', 'number decimal signed percent thousands price money currency'],
  ['Time and dates', 'date localdate written time12 time24 duration zone'],
  ['Internet', 'email domain ip url path'],
  ['Discord', 'mention channel role invite emote timestamp'],
  ['Software and IDs', 'version commit issue order sku uuid tracking'],
  ['Formatting', 'quoted brackets hashtag multi'],
  ['References', 'reuse group'],
] as const;
const kinds = entries.flatMap(([group, keys]) => (keys.split(' ') as Kind[]).map((kind) => ({ group, kind, ...catalog[kind] })));

export function BlockPanel(p: {
  parts: Block[];
  index: number;
  patch: (change: Partial<Block>) => void;
  replace: (parts: Block[], selected: number) => void;
  move: (to: number) => void;
}) {
  const item = () => p.parts[p.index]!;
  const [search, setSearch] = createSignal('');
  const [library, setLibrary] = createSignal(false);
  const [cut, setCut] = createSignal(false);
  const [cutError, setCutError] = createSignal(false);
  const [more, setMore] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  let position!: HTMLInputElement;
  const names = () => named(p.parts.slice(0, p.index));
  const choose = (kind: Kind) => {
    setLibrary(false);
    setSearch('');
    p.patch({ kind, value: undefined, ref: kind === 'reuse' ? names()[0] : undefined });
  };
  const commit = () => {
    const word = draft().trim();
    if (word && !item().words.includes(word)) p.patch({ words: [...item().words, word] });
    setDraft('');
  };
  const join = () => Math.min(p.index, p.parts.length - 2);
  const doSplit = () => {
    const parts = split(p.parts, p.index, position.selectionStart ?? 0);
    if (parts) {
      p.replace(parts, p.index + 1);
      setCut(false);
    } else setCutError(true);
  };
  const type = () => item().kind;
  return (
    <>
      <div class={css.between}>
        <div class={css.row}>
          Match <strong title={item().text}>“{item().text}”</strong> as
          <Button active={library()} onClick={() => setLibrary(!library())}>
            {catalog[type()].label} ▾
          </Button>
        </div>
        <div class={css.row}>
          <Show
            when={item().inner}
            fallback={
              <Button
                disabled={item().text.length < 2}
                onClick={() => {
                  setCut(!cut());
                  setCutError(false);
                  if (cut()) queueMicrotask(() => position?.focus());
                }}
              >
                Split
              </Button>
            }
          >
            <Button onClick={() => p.replace(ungroup(p.parts, p.index), p.index)}>Ungroup</Button>
          </Show>
          <Show when={p.parts.length > 1}>
            <Button icon="link" onClick={() => p.replace(merge(p.parts, join()), join())}>
              Merge {join() === p.index ? 'right' : 'left'}
            </Button>
            <Button plain label="Move left" icon="chevronLeft" disabled={p.index === 0} onClick={() => p.move(p.index - 1)} />
            <Button plain label="Move right" icon="chevronRight" disabled={p.index === p.parts.length - 1} onClick={() => p.move(p.index + 1)} />
          </Show>
        </div>
      </div>
      <Show when={library()}>
        <input
          aria-label="Search match types"
          type="search"
          placeholder="Find a match type, like price, emoji or date"
          value={search()}
          onInput={(e) => setSearch(e.currentTarget.value)}
        />
        <div class={css.library}>
          <For each={entries}>
            {([group]) => {
              const rows = () =>
                kinds.filter(
                  (k) =>
                    k.group === group &&
                    (k.kind !== 'group' || item().inner) &&
                    (group + ' ' + k.label + ' ' + k.kind).toLowerCase().includes(search().trim().toLowerCase()),
                );
              return (
                <Show when={rows().length}>
                  <b>{group}</b>
                  <div class={css.row}>
                    <For each={rows()}>
                      {(k) => (
                        <Button active={k.kind === type()} onClick={() => choose(k.kind)}>
                          {k.label}
                        </Button>
                      )}
                    </For>
                  </div>
                </Show>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={cut()}>
        <div class={css.row}>
          Place the cursor where the text should split.
          <input ref={position} type="text" readOnly aria-label="Split position" value={item().text} />
          <Button onClick={doSplit}>Split here</Button>
          <Show when={cutError()}>
            <span class="cp-error">Choose a point inside the text.</span>
          </Show>
        </div>
      </Show>
      <Show when={type() === 'fixed'}>
        <Button plain icon="swap" onClick={() => choose('list')}>
          Add alternative words or phrases
        </Button>
      </Show>
      <Show when={type() === 'list' || type() === 'except'}>
        <div class={css.stack}>
          <span>{type() === 'list' ? 'Allowed words or phrases' : 'Excluded words or phrases'}</span>
          <div class={css.entry}>
            <div class={css.pool}>
              <For each={item().words}>
                {(word) => <RemovableChip label={word} onRemove={() => p.patch({ words: item().words.filter((w) => w !== word) })} />}
              </For>
              <input
                aria-label="Add word or phrase"
                placeholder="Add another…"
                value={draft()}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
            </div>
            <Button icon="plus" disabled={!draft().trim()} onClick={commit}>
              Add
            </Button>
          </div>
        </div>
      </Show>
      <Show when={type() === 'number'}>
        <label>
          Digits{' '}
          <NumberField label="Digits" value={item().size} placeholder="Any" change={(n) => p.patch({ size: Number.isNaN(n) ? undefined : n })} />{' '}
          to{' '}
          <NumberField
            label="Maximum digits"
            value={item().sizeMax}
            placeholder="Same"
            change={(n) => p.patch({ sizeMax: Number.isNaN(n) ? undefined : n })}
          />
        </label>
      </Show>
      <Show when={type() === 'letters'}>
        <label>
          Letters <NumberField label="Minimum letters" value={item().min ?? 3} change={(min) => p.patch({ min })} /> to{' '}
          <NumberField label="Maximum letters" value={item().max ?? 8} change={(max) => p.patch({ max })} />
        </label>
      </Show>
      <Show when={['starts', 'ends', 'contains', 'chars'].includes(type())}>
        <label>
          {type() === 'chars' ? 'Allowed set' : 'Text to find'}{' '}
          <input
            value={item().value ?? (type() === 'chars' ? 'a-zA-Z0-9-' : item().text)}
            onInput={(e) => p.patch({ value: e.currentTarget.value })}
          />
        </label>
      </Show>
      <Show when={type() === 'reuse'}>
        <Show when={names().length} fallback="Name an earlier block in Captures first.">
          <Choice
            label="Use capture"
            items={Object.fromEntries(names().map((n) => [n, n]))}
            value={item().ref ?? ''}
            change={(ref) => p.patch({ ref })}
          />
        </Show>
      </Show>
      <div class={css.row}>
        Repeat{' '}
        <Choice
          label="Repeat"
          items={{ once: 'Once', optional: 'Optional', many: 'Range' }}
          value={item().repeat ?? 'once'}
          change={(repeat) => p.patch({ repeat })}
        />
        <Show when={item().repeat === 'many'}>
          <NumberField label="Minimum repeats" value={item().from ?? 2} change={(from) => p.patch({ from })} /> to
          <NumberField label="Maximum repeats" value={item().to ?? 5} change={(to) => p.patch({ to })} />
        </Show>
        <Check label="Whole words" value={item().edge} change={(edge) => p.patch({ edge })} />
        <Show when={item().repeat === 'many' || ['word', 'words', 'multi', 'unicode', 'chars'].includes(type())}>
          <Check label="Shortest first" value={item().lazy} change={(lazy) => p.patch({ lazy })} />
        </Show>
        <Button plain icon="settings" onClick={() => setMore(!more())}>
          Lookarounds
        </Button>
      </div>
      <Show when={more() || item().context}>
        <div class={css.row}>
          <Choice
            label="Context"
            items={{
              '': 'No restriction',
              after: 'Must follow',
              notAfter: 'Must not follow',
              before: 'Must precede',
              notBefore: 'Must not precede',
            }}
            value={item().context ?? ''}
            change={(context) => p.patch({ context: context || undefined })}
          />
          <Show when={item().context}>
            <input
              aria-label="Context text"
              placeholder="Text just outside this block"
              value={item().guard ?? ''}
              onInput={(e) => p.patch({ guard: e.currentTarget.value })}
            />
          </Show>
        </div>
      </Show>
      <Tutor>
        {item().context
          ? 'A lookaround checks nearby text without including it. '
          : item().repeat === 'optional'
            ? 'A question mark makes the block and its space optional. '
            : item().repeat === 'many'
              ? 'Braces set the number of repeats. '
              : ''}
        {type() === 'list' && item().words.length >= 2 ? (
          <>
            <code>{item().words.join('|')}</code> matches{' '}
            {item()
              .words.map((w) => '“' + w + '”')
              .join(' or ')}
            .{' '}
          </>
        ) : null}
        {type() === 'list' && item().words.length < 2
          ? 'Add another choice. For example, (?:me|us) accepts “me” or “us”.'
          : catalog[type()].hint}
      </Tutor>
    </>
  );
}
