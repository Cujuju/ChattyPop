import { For, Match, Show, Switch } from 'solid-js';
import { createWorkshopDraft } from './draft';
import { Portal } from 'solid-js/web';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import { guidedSource } from '@shared/guidedPattern';
import type { TextMatch } from '@shared/keywordPattern';
import type { RulePlaces } from '@shared/rules';
import type { ContentKind } from '@shared/messageContent';
import { ModalDialog } from '@/ui/ModalDialog';
import { errorText } from '@/ui/format';
import { Icon, type IconName } from '@/ui/icons';
import { PatternTester } from '../PatternTester';
import { BlockPanel } from './BlockPanel';
import { CapturePanel, Connections, FilterPanel, MessagePanel } from './Panels';
import { Button, Check } from './controls';
import { detect, makeChoice, spans, splitWords } from './editing';
import { templates, type Panel } from './examples';
import { Flow, tone } from './Flow';
import { Manual } from './Manual';
import { Tests } from './Tests';
import css from './Workshop.module.css';

const tabs: [Panel, string, IconName][] = [
  ['block', 'Block', 'apps'],
  ['links', 'Connections', 'link'],
  ['message', 'Message', 'conversation'],
  ['captures', 'Captures', 'tag'],
  ['filters', 'Filters', 'filter'],
];
export function PatternWorkshop(p: {
  value: TextMatch;
  canAskJev: boolean;
  manual: boolean;
  where: RulePlaces;
  contains: ContentKind[] | null;
  cancel: () => void;
  apply: (v: TextMatch) => void;
}) {
  const {
    draft,
    history,
    panel,
    setPanel,
    hover,
    point,
    selection,
    setSelection,
    full,
    setFull,
    notice,
    setNotice,
    s,
    index,
    examples,
    result,
    save,
    change,
    select,
    patch,
    replace,
    move,
    setMode,
    load,
    update,
    reset,
    undo,
  } = createWorkshopDraft(p.value, p.manual);
  let input!: HTMLTextAreaElement;
  let body!: HTMLDivElement;
  const highlighted = () => spans(s().parts)[hover()];
  const readSelection = () => setSelection([input.selectionStart, input.selectionEnd]);
  const make = () => {
    const range = makeChoice(s().parts, ...selection());
    if (!range) return;
    replace(range.parts, range.selected);
    queueMicrotask(() => {
      const field = body.querySelector<HTMLInputElement>('[aria-label="Add word or phrase"]');
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: 'nearest' });
    });
  };
  const auto = () => {
    const found = detect(s().parts);
    if (found.selected < 0) setNotice('No new patterns detected. Highlight a phrase to make a block.');
    else replace(found.parts, found.selected);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result().re!.toString());
      setNotice('Regex copied.');
    } catch (e) {
      setNotice(errorText(e));
    }
  };
  const blocked = () => !p.canAskJev && s().filter === 'meaning';
  const preview = () =>
    examples()
      .map(([t]) => result().prepared?.check(t).alert)
      .find(Boolean);
  const count = (tab: Panel) =>
    ({
      block: 0,
      links: s().parts.filter((b) => b.link).length,
      message: [s().whole, s().scope !== 'any', s().other, s().require, s().exclude].filter(Boolean).length,
      captures: s().parts.filter((b) => b.cap || b.anon).length,
      filters: Number(s().filter !== 'off'),
    })[tab];
  return (
    <Portal>
      <ModalDialog id="patternWorkshop" open title="Build a pattern" size="wide" flush onClose={p.cancel}>
        <div ref={body} class={css.workshop}>
          <div class={css.content}>
            <div class={css.editor}>
              <div class={css.between}>
                <SegGroup role="radiogroup" ariaLabel="Pattern editor" value={s().manual ? 'manual' : 'guided'} onChange={setMode}>
                  <SegButton value="guided" label="Guided" size="sm" />
                  <SegButton value="manual" label="Edit regex" size="sm" />
                </SegGroup>
                <div class={css.row}>
                  <Button plain icon="undo" disabled={!history().length} onClick={undo}>
                    Undo
                  </Button>
                  <Button plain icon="refresh" onClick={reset}>
                    Reset
                  </Button>
                </div>
              </div>
              <Show
                when={!s().manual}
                fallback={
                  <Manual
                    value={s().manual!}
                    change={(manual) => change({ manual })}
                    hasGuided={!!s().parts.length}
                    reload={() => {
                      try {
                        change({ manual: { body: guidedSource(s()), flags: s().flags } });
                      } catch (e) {
                        setNotice(errorText(e));
                      }
                    }}
                  />
                }
              >
                <div class={css.presets}>
                  Try{' '}
                  <For each={templates}>
                    {(title, i) => (
                      <Button plain active={draft().demo === i()} onClick={() => load(i())}>
                        {title}
                      </Button>
                    )}
                  </For>
                </div>
                <div class={css.entry}>
                  <Icon name="conversation" />
                  <div class={css.source}>
                    <Show when={highlighted()}>
                      {(span) => (
                        <div class={css.mirror} aria-hidden="true">
                          {draft().message.slice(0, span().a)}
                          <mark data-tone={tone(span().p, span().i)}>{span().p.text}</mark>
                          {draft().message.slice(span().b)}
                        </div>
                      )}
                    </Show>
                    <textarea
                      ref={input}
                      rows={1}
                      aria-label="Example message"
                      placeholder="Paste a message here"
                      value={draft().message}
                      onInput={() => update(input.value)}
                      onSelect={readSelection}
                      onMouseUp={readSelection}
                      onKeyUp={readSelection}
                    />
                  </div>
                  <Button
                    icon="plus"
                    disabled={
                      !draft()
                        .message.slice(...selection())
                        .trim()
                    }
                    onClick={make}
                  >
                    Make block
                  </Button>
                </div>
                <div class={css.between}>
                  <span>Highlight a word or phrase above, then choose Make block.</span>
                  <div class={css.row}>
                    <Button plain disabled={!s().parts.length} onClick={() => replace(splitWords(s().parts), 0)}>
                      Split words
                    </Button>
                    <Button plain icon="star" disabled={!s().parts.length} onClick={auto}>
                      Auto-detect
                    </Button>
                  </div>
                </div>
              </Show>
              <Show when={s().parts.length || s().manual}>
                <div class={css.canvas}>
                  <Show when={!s().manual}>
                    <Flow
                      s={s()}
                      index={index()}
                      hover={hover()}
                      point={point}
                      select={(i, link) => {
                        select(i);
                        setPanel(link ? 'links' : 'block');
                      }}
                      move={move}
                    />
                  </Show>
                  <div class={css.between}>
                    <span>{s().manual ? 'JavaScript regex. Guided edits stay separate.' : 'Click a link to set spacing or order.'}</span>
                    <div class={css.row}>
                      <Button plain onClick={() => setFull(!full())}>
                        {full() ? 'Hide' : 'Full'} regex
                      </Button>
                      <Button plain icon="copy" disabled={!result().re} onClick={() => void copy()}>
                        Copy regex
                      </Button>
                    </div>
                  </div>
                  <Show when={full()}>
                    <code class={css.code}>{result().re?.toString()}</code>
                  </Show>
                </div>
              </Show>
            </div>
            <Show when={s().parts.length || s().manual}>
              <div class={css.tabs}>
                <For each={tabs.filter(([t]) => !s().manual || ['captures', 'filters'].includes(t))}>
                  {([t, title, icon]) => (
                    <Button plain active={panel() === t} icon={icon} onClick={() => setPanel(t)}>
                      {title}
                      {count(t) ? ' · ' + count(t) : ''}
                    </Button>
                  )}
                </For>
              </div>
              <div class={css.inspector}>
                <Switch>
                  <Match when={panel() === 'block' && !s().manual}>
                    <Show keyed when={index() + 1}>
                      {(_key) => (
                        <BlockPanel parts={s().parts} index={index()} patch={patch} replace={replace} move={(to) => move(index(), to)} />
                      )}
                    </Show>
                  </Match>
                  <Match when={panel() === 'links'}>
                    <Connections s={s()} index={index()} select={select} patch={patch} replace={replace} change={change} />
                  </Match>
                  <Match when={panel() === 'message'}>
                    <MessagePanel s={s()} change={change} />
                  </Match>
                  <Match when={panel() === 'captures'}>
                    <CapturePanel s={s()} change={change} index={index()} select={select} patch={patch} re={result().re} preview={preview()} />
                  </Match>
                  <Match when={panel() === 'filters'}>
                    <FilterPanel s={s()} change={change} re={result().re} />
                  </Match>
                </Switch>
                <Show when={result().error}>
                  <div class="cp-error" role="alert">
                    {result().error}
                  </div>
                </Show>
              </div>
            </Show>
            <div class={css.checks}>
              <Show when={blocked()}>
                <span class="cp-error" role="alert">
                  Similar meaning requires a message trigger and no other Jev question in this rule.
                </span>
              </Show>
              <Show when={notice()}>
                <output class={css.notice}>{notice()}</output>
              </Show>
              <Tests
                s={s()}
                pattern={result().prepared}
                examples={examples()}
                set={(examples) => save({ ...draft(), examples, customExamples: true })}
              />
              <PatternTester
                archiveOnly
                re={result().prepared?.re ?? null}
                pattern={result().value ?? ''}
                where={p.where}
                contains={p.contains}
              />
            </div>
          </div>
          <div class={css.footer}>
            <Show when={!s().manual}>
              <Check label="Match case" value={!s().flags.includes('i')} change={(v) => change({ flags: v ? 'u' : 'iu' })} />
            </Show>
            <div class={css.row}>
              <Button plain onClick={p.cancel}>
                Cancel
              </Button>
              <button
                type="button"
                class="cp-primary cp-primary-lg"
                disabled={blocked() || !result().value}
                onClick={() => p.apply(result().value!)}
              >
                Use pattern <Icon name="check" />
              </button>
            </div>
          </div>
        </div>
      </ModalDialog>
    </Portal>
  );
}
