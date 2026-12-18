// Alternative matches and narrowing filters from host and plugin kinds, each shown once added.
import { For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import { type Rule, type RuleInput, type RuleSpec } from '@shared/rules';
import { asksJev, ruleKind, ruleKinds, type RuleKind } from '@shared/ruleKinds';
import { ruleKindPlugin } from '@shared/ruleAvailability';
import { PluginPart } from './PluginPart';
import { kindOffered } from '@/plugins/slots';
import { AddOns, Field, Or, Step, type AddOn } from './fields';
import { ChipRow } from './pickers';
import { kindView, filterView } from './kinds';
import { conditionsText } from './summaries';
import styles from './Rules.module.css';

/** Any match suffices. Every selected filter must also hold. */
export function MatchStep(props: { input: RuleInput; rule: Rule | null; onSpec: (patch: Partial<RuleSpec>) => void }) {
  const spec = () => props.input.spec;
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
        (!k.asksJev || !spec().match.some((p) => p.type !== k.type && asksJev(p))),
    );
  const inSpec = (k: RuleKind): boolean => spec().match.some((p) => p.type === k.type);
  const present = () => offered().filter(inSpec);
  const addMatch = (k: RuleKind): void => setPart('match', k.type, k.create());
  const removeMatch = (type: string): void => setPart('match', type, undefined);

  const label = (k: RuleKind): string => k.type === 'text' ? 'Message text' : k.label;
  const addOns = (): AddOn[] => offered().filter((k) => !inSpec(k))
    .map((k) => ({ label: label(k), hint: k.hint || undefined, onAdd: () => addMatch(k) }));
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
      <Step title="Conditions" summary={conditionsText(spec().match, spec().narrow) || 'Every message in scope'}>
        <div class={styles.card}>
          <p class={styles.groupLabel}>Match any</p>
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
                  label={kindView('match', k.type)?.label?.() ?? label(k)}
                  for={k.type === 'meaning' ? `rule-${k.type}` : undefined}
                  hint={k.hint}
                  removeLabel={`Remove ${label(k)}`}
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
          <Show when={!spec().match.length}>
            <p class={styles.cardNote}>{spec().narrow.length ? 'Only the filters below apply.' : 'Every message in scope matches.'}</p>
          </Show>
          <AddOns items={addOns()} note={jevNote()} />
          <div class={styles.filters}>
            <p class={styles.groupLabel}>Required filters</p>
            <p class={styles.cardNote}>Each filter must match. Within a filter, any selected value counts.</p>
            <For each={spec().narrow.filter((part) => !ruleKind('filters', part.type))}>
              {(part) => (
                <Field label={part.type} hint="Its plugin isn't installed." removeLabel={`Remove ${part.type}`} onRemove={() => setPart('narrow', part.type, undefined)}>
                  {null}
                </Field>
              )}
            </For>
            <div class={styles.filterChoices}>
              <For each={ruleKinds('filters').filter((k) => kindOffered(k.type) || spec().narrow.some((p) => p.type === k.type))}>
                {(k) => {
                  const part = () => spec().narrow.find((p) => p.type === k.type);
                  const config = () => part()?.config ?? k.create();
                  const change = (value: unknown) => setPart('narrow', k.type, value);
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
        </div>
      </Step>
    );
  }
}
