// Matches (any or all, a kind possibly repeated) and narrowing filters from host and plugin kinds, each shown once added.
import { For, Index, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import { type Rule, type RuleInput, type RulePart, type RuleSpec } from '@shared/rules';
import { asksJev, ruleKind, ruleKinds, type RuleKind } from '@shared/ruleKinds';
import { ruleKindPlugin } from '@shared/ruleAvailability';
import { PluginPart } from './PluginPart';
import { RuleTester } from './RuleTester';
import { kindOffered } from '@/plugins/slots';
import { AddOns, Field, Joiner, Step, type AddOn } from './fields';
import { ChipRow } from './pickers';
import { kindView, filterView } from './kinds';
import { conditionsText } from './summaries';
import styles from './Rules.module.css';

/** Any match suffices, or with matchAll every one must hold. Every selected filter must also hold. */
export function MatchStep(props: { input: RuleInput; rule: Rule | null; onSpec: (patch: Partial<RuleSpec>) => void }) {
  const spec = () => props.input.spec;
  /** Filters are one part per kind: a kind's config holds its alternatives. */
  const setFilter = (type: string, config: unknown): void => {
    const parts = spec().narrow;
    const next =
      config === undefined
        ? parts.filter((p) => p.type !== type)
        : parts.some((p) => p.type === type)
          ? parts.map((p) => (p.type === type ? { type, config } : p))
          : [...parts, { type, config }];
    props.onSpec({ narrow: next });
  };
  // Matches are kept by position: a kind may repeat.
  const setMatch = (index: number, config: unknown): void =>
    props.onSpec({ match: spec().match.map((p, i) => (i === index ? { ...p, config } : p)) });
  const removeMatch = (index: number): void => props.onSpec({ match: spec().match.filter((_, i) => i !== index) });
  const addMatch = (k: RuleKind): void => props.onSpec({ match: [...spec().match, { type: k.type, config: k.create() }] });
  /** The rule as one match's editor sees the others: without that match. */
  const othersOf = (index: number): RuleSpec => ({ ...spec(), match: spec().match.filter((_, i) => i !== index) });

  // A rule asks Jev at most one question, so a Jev kind is offered only while no match asks one.
  const addOns = (): AddOn[] =>
    ruleKinds('match')
      .filter(
        (k) =>
          kindOffered(k.type) &&
          !kindView('match', k.type)?.managedOnly &&
          (!k.asksJev || (spec().trigger.type === MESSAGE_TRIGGER && !spec().match.some((p) => asksJev(p)))),
      )
      .map((k) => ({ label: label(k), hint: k.hint || undefined, onAdd: () => addMatch(k) }));
  const label = (k: RuleKind): string => k.type === 'text' ? 'Message text' : k.label;
  const partLabel = (p: RulePart) => {
    const k = ruleKind('match', p.type);
    return k ? (kindView('match', k.type)?.label?.() ?? label(k)) : p.type;
  };
  const jevNote = () =>
    spec().trigger.type !== MESSAGE_TRIGGER ? 'By meaning and Jev questions need a rule that starts on a message.' : undefined;

  return (
    <Show when={props.rule?.builtin} fallback={<MatchFields />}>
      <Step title="Conditions">
        <div class={styles.card}>
          <For each={spec().match}>
            {(p) => (
              <Dynamic
                component={kindView('match', p.type)?.Editor}
                id={`rule-${p.type}`}
                config={p.config}
                onChange={() => undefined}
              />
            )}
          </For>
        </div>
      </Step>
    </Show>
  );

  function MatchFields() {
    return (
      <Step title="Conditions" summary={conditionsText(spec().match, spec().narrow, spec().matchAll) || 'Every message in scope'}>
        <div class={styles.card}>
          <div class={styles.groupHead}>
            <p class={styles.groupLabel}>Match</p>
            <Show when={spec().match.length > 1}>
              <SegGroup
                role="radiogroup"
                ariaLabel="Which matches must hold"
                value={spec().matchAll ? 'all' : 'any'}
                onChange={(v: string) => props.onSpec({ matchAll: v === 'all' || undefined })}
              >
                <SegButton value="any" label="Any" size="sm" />
                <SegButton value="all" label="All" size="sm" />
              </SegGroup>
            </Show>
          </div>
          {/* Keyed by position, remounted when a position's kind changes; editors already follow outside config changes (Revert). */}
          <Index each={spec().match}>
            {(part, index) => (
              <>
                <Show when={index > 0}>
                  <Joiner word={spec().matchAll ? 'and' : 'or'} />
                </Show>
                <Show when={part().type} keyed>
                  {(type) => {
                    const k = ruleKind('match', type);
                    const id = `rule-${type}-${index}`;
                    return (
                      <Field
                        label={partLabel(part())}
                        for={type === 'meaning' ? id : undefined}
                        hint={k ? k.hint : "Its plugin isn't installed."}
                        removeLabel={`Remove ${k ? label(k) : type}`}
                        onRemove={() => removeMatch(index)}
                      >
                        <Show when={k}>
                          <Dynamic
                            component={kindView('match', type)?.Editor}
                            id={id}
                            config={part().config}
                            spec={othersOf(index)}
                            onChange={(c: unknown) => setMatch(index, c)}
                          />
                        </Show>
                      </Field>
                    );
                  }}
                </Show>
              </>
            )}
          </Index>
          <Show when={!spec().match.length}>
            <p class={styles.cardNote}>{spec().narrow.length ? 'Only the filters below apply.' : 'Every message in scope matches.'}</p>
          </Show>
          <AddOns items={addOns()} note={jevNote()} />
          <div class={styles.filters}>
            <p class={styles.groupLabel}>Required filters</p>
            <p class={styles.cardNote}>Each filter must match. Within a filter, any selected value counts.</p>
            <For each={spec().narrow.filter((part) => !ruleKind('filters', part.type))}>
              {(part) => (
                <Field label={part.type} hint="Its plugin isn't installed." removeLabel={`Remove ${part.type}`} onRemove={() => setFilter(part.type, undefined)}>
                  {null}
                </Field>
              )}
            </For>
            <div class={styles.filterChoices}>
              <For each={ruleKinds('filters').filter((k) => kindOffered(k.type) || spec().narrow.some((p) => p.type === k.type))}>
                {(k) => {
                  const part = () => spec().narrow.find((p) => p.type === k.type);
                  const config = () => part()?.config ?? k.create();
                  const change = (value: unknown) => setFilter(k.type, value);
                  return (
                    <Show
                      when={ruleKindPlugin(k.type)}
                      fallback={
                        <ChipRow
                          items={filterView(k.type)?.chips(config()).map((label, index) => ({ label, index })) ?? []}
                          label={(c) => c.label}
                          onRemove={(c) => change(filterView(k.type)?.remove(config(), c.index))}
                        >
                          <Dynamic
                            component={kindView('filters', k.type)?.Editor}
                            id={`rule-${k.type}`}
                            config={config()}
                            onChange={change}
                          />
                        </ChipRow>
                      }
                    >
                      <PluginPart section="filters" kind={k} part={part()} onChange={change} />
                    </Show>
                  );
                }}
              </For>
            </div>
          </div>
          <RuleTester spec={spec()} />
        </div>
      </Step>
    );
  }
}
