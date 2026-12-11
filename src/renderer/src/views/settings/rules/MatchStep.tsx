// Alternative matches and narrowing filters from host and plugin kinds, each shown once added.
import { For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import { type Rule, type RuleInput, type RuleSpec } from '@shared/rules';
import { ruleKind, ruleKinds, type RuleKind } from '@shared/ruleKinds';
import { ruleKindPlugin } from '@shared/ruleAvailability';
import { PluginPart } from './PluginPart';
import { kindOffered } from '@/plugins/slots';
import { AddOns, Field, Or, Step, createAdded, type AddOn } from './fields';
import { ChipRow } from './pickers';
import { kindView, filterView } from './kinds';
import { conditionsText } from './summaries';
import styles from './Rules.module.css';

/** The `added` key of the "And it has" section; match keys are kind types. */
const AND_SECTION = 'and';

/** If: any added match suffices, then every narrowing filter must hold. */
export function MatchStep(props: { input: RuleInput; rule: Rule | null; onSpec: (patch: Partial<RuleSpec>) => void }) {
  const spec = () => props.input.spec;
  const added = createAdded();
  const setPart = (section: 'match' | 'narrow', type: string, config: unknown): void => {
    const parts = spec()[section];
    const next =
      config === undefined
        ? parts.filter((p) => p.type !== type)
        : parts.some((p) => p.type === type)
          ? parts.map((p) => (p.type === type ? { type, config } : p))
          : [...parts, { type, config }];
    props.onSpec({ [section]: next });
  };
  const offered = () =>
    ruleKinds('match').filter(
      (k) =>
        (kindOffered(k.type) || spec().match.some((p) => p.type === k.type)) &&
        !kindView('match', k.type)?.managedOnly &&
        (!k.asksJev || spec().trigger.type === MESSAGE_TRIGGER) &&
        (!k.asksJev || !spec().match.some((p) => p.type !== k.type && ruleKind('match', p.type)?.asksJev)),
    );
  const inSpec = (k: RuleKind): boolean => spec().match.some((p) => p.type === k.type);
  const present = () => offered().filter(inSpec);
  const addMatch = (k: RuleKind): void => setPart('match', k.type, k.create());
  const removeMatch = (type: string): void => setPart('match', type, undefined);

  const knownNarrow = () => spec().narrow.filter((p) => ruleKind('filters', p.type));
  const andShown = (): boolean => knownNarrow().length > 0 || added.has(AND_SECTION);
  const removeAnd = (): void => {
    added.drop(AND_SECTION);
    props.onSpec({ narrow: spec().narrow.filter((p) => !ruleKind('filters', p.type)) });
  };
  /** Each narrowing chip identifies its kind and selected entry for removal. */
  const chips = () =>
    spec().narrow.filter((p) => !ruleKindPlugin(p.type)).flatMap((p) =>
      (filterView(p.type)?.chips(p.config) ?? []).map((label, index) => ({ p, label, index })),
    );
  const addOns = (): AddOn[] => [
    ...offered()
      .filter((k) => !inSpec(k))
      .map((k) => ({ label: k.label, hint: k.hint || undefined, onAdd: () => addMatch(k) })),
    ...(andShown() ? [] : [{ label: 'And it has…', hint: 'Narrows the match, or matches alone', onAdd: () => added.add(AND_SECTION) }]),
  ];
  const jevNote = () =>
    spec().trigger.type !== MESSAGE_TRIGGER ? 'By meaning and Jev questions need a rule that starts on a message.' : undefined;

  return (
    <Show when={props.rule?.builtin} fallback={<MatchFields />}>
      <Step title="If">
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
      <Step title="If" summary={conditionsText(spec().match, spec().narrow) || 'Every message'}>
        <div class={styles.card}>
          <For each={spec().match.filter((part) => !ruleKind('match', part.type))}>
            {(part) => (
              <Field label={part.type} hint="Its plugin isn't installed." removeLabel={`Remove ${part.type}`} onRemove={() => removeMatch(part.type)}>
                {null}
              </Field>
            )}
          </For>
          <For each={present()}>
            {(k, index) => (
              <>
                <Show when={index() > 0}>
                  <Or />
                </Show>
                <Field
                  label={kindView('match', k.type)?.label?.() ?? k.label}
                  for={`rule-${k.type}`}
                  hint={k.hint}
                  removeLabel={`Remove ${k.label}`}
                  onRemove={() => removeMatch(k.type)}
                >
                  <Dynamic
                    component={kindView('match', k.type)?.Editor}
                    id={`rule-${k.type}`}
                    config={spec().match.find((p) => p.type === k.type)?.config}
                    spec={spec()}
                    onChange={(c: unknown) => setPart('match', k.type, c)}
                  />
                </Field>
              </>
            )}
          </For>
          <Show when={!spec().match.length && !andShown()}>
            <p class={`${styles.hint} ${styles.cardNote}`}>No condition yet: the rule runs on every message that passes When.</p>
          </Show>
          <Show when={andShown()}>
            <Field label="And it has" tone="narrow" hint="Narrows the match, or matches alone." removeLabel="Remove And it has" onRemove={removeAnd}>
              <For each={spec().narrow.filter((part) => !ruleKind('filters', part.type))}>
                {(part) => (
                  <Field label={part.type} hint="Its plugin isn't installed." removeLabel={`Remove ${part.type}`} onRemove={() => setPart('narrow', part.type, undefined)}>
                    {null}
                  </Field>
                )}
              </For>
              <ChipRow
                items={chips()}
                label={(c) => c.label}
                onRemove={(c) => {
                  added.add(AND_SECTION); // removing the last chip keeps the section open
                  setPart('narrow', c.p.type, filterView(c.p.type)?.remove(c.p.config, c.index));
                }}
              >
                <For each={ruleKinds('filters').filter((k) => kindOffered(k.type) || spec().narrow.some((p) => p.type === k.type))}>
                  {(k) => (
                    <Show
                      when={ruleKindPlugin(k.type)}
                      fallback={
                        <Dynamic
                          component={kindView('filters', k.type)?.Editor}
                          id={`rule-${k.type}`}
                          config={spec().narrow.find((p) => p.type === k.type)?.config ?? k.create()}
                          onChange={(c: unknown) => setPart('narrow', k.type, c)}
                        />
                      }
                    >
                      <PluginPart
                        section="filters"
                        kind={k}
                        part={spec().narrow.find((p) => p.type === k.type)}
                        onChange={(c) => setPart('narrow', k.type, c)}
                      />
                    </Show>
                  )}
                </For>
              </ChipRow>
            </Field>
          </Show>
          <AddOns items={addOns()} note={jevNote()} />
        </div>
      </Step>
    );
  }
}
