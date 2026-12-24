// Timing and message sources.
import { Dynamic } from 'solid-js/web';
import { For, Show, createResource, createSignal } from 'solid-js';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import { settled } from '@plugin-sdk/renderer/settled';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import { triggerChange } from './triggerChange';
import { ruleKind, ruleKinds } from '@shared/ruleKinds';
import { confirmDialog } from '@/state/dialogs';
import type { Rule, RuleGates, RuleInput, RuleSpec } from '@shared/rules';
import { findPeople, peopleByIds } from '@/state/rules';
import { personOption } from '@/panels/chat/PersonName';
import type { SearchOption } from '@/ui/SearchSelect';
import { kindOffered } from '@/plugins/slots';
import { countText } from '@/ui/format';
import { Select } from '@/ui/Select';
import { triggerView } from './kinds';
import { Field, Step, listOrUndefined } from './fields';
import { AddPicker, ChipRow } from './pickers';
import { PlacePicker } from '../PlacePicker';
import styles from './Rules.module.css';

type Who = 'anyone' | 'only' | 'but';
type Which = 'edits' | 'missed';
/** People offered per search. */
const PEOPLE_SHOWN = 20;
const WHICH_LABEL: Record<Which, string> = { edits: 'Edited messages', missed: 'Messages missed while closed' };

export function GatesStep(props: {
  input: RuleInput;
  rule: Rule | null;
  onSpec: (patch: Partial<RuleSpec>) => void;
}) {
  const spec = () => props.input.spec;
  const gates = () => spec().gates;
  const setGates = (patch: Partial<RuleGates>): void => props.onSpec({ gates: { ...gates(), ...patch } });

  const timed = () => ruleKind('triggers', spec().trigger.type)?.event === 'window';
  const options = () => [
    ...(!ruleKind('triggers', spec().trigger.type)
      ? [{ value: spec().trigger.type, label: spec().trigger.type, type: spec().trigger.type, create: () => spec().trigger.config }]
      : []),
    ...ruleKinds('triggers').filter((k) => kindOffered(k.type) || k.type === spec().trigger.type).flatMap((k) =>
      (triggerView(k.type)?.choices ?? [{ value: k.type, label: k.label, create: k.create }]).map((choice) => ({
        ...choice,
        type: k.type,
      })),
    ),
  ];
  const selected = () => triggerView(spec().trigger.type)?.choice?.(spec().trigger.config) ?? spec().trigger.type;
  const pickTrigger = async (value: string): Promise<void> => {
    if (value === selected()) return;
    const choice = options().find((o) => o.value === value);
    if (!choice) return;
    const { patch, removed, windowed } = triggerChange(spec(), { type: choice.type, config: choice.create() });
    if (removed.length && !(await confirmDialog({
      title: 'Change trigger?',
      message: 'Changing the trigger removes ' + removed.join(', ') + ' from this draft.',
      confirmLabel: 'Change trigger',
      danger: true,
    }))) return;
    if (windowed) setPendingWho('anyone');
    props.onSpec(patch);
  };

  const hasWhere = (): boolean => !!(gates().guildIds?.length || gates().channelIds?.length);

  // "Only"/"Anyone but" with nobody picked still means anyone; held here until the first person.
  const [pendingWho, setPendingWho] = createSignal<Who>('anyone');
  const who = (): Who => (gates().authorIds?.length ? (gates().authorsNot ? 'but' : 'only') : pendingWho());
  const chooseWho = (w: Who): void => {
    setPendingWho(w);
    if (w === 'anyone') setGates({ authorIds: undefined, authorsNot: undefined });
    else setGates({ authorsNot: w === 'but' || undefined });
  };
  const removePerson = (id: string): void => {
    setPendingWho(who()); // removing the last person keeps "Only" / "Anyone but" chosen
    setGates({ authorIds: listOrUndefined((gates().authorIds ?? []).filter((x) => x !== id)) });
  };
  const [people] = createResource(() => gates().authorIds ?? [], peopleByIds, { initialValue: [] });
  const personName = (id: string): string => settled(people)?.find((p) => p.id === id)?.name ?? id;
  const searchPeople = async (q: string): Promise<SearchOption[]> =>
    (await findPeople(q, PEOPLE_SHOWN))
      .filter((p) => !gates().authorIds?.includes(p.id))
      .map((p) => personOption({ userId: p.id, channelId: null, fallback: p.name, note: p.username ?? undefined }));

  /** The Also gates this trigger allows: edits need the message trigger. */
  const whichOffered = (): Which[] => [...(spec().trigger.type === MESSAGE_TRIGGER ? ['edits' as const] : []), 'missed'];
  const which = (): Which[] => whichOffered().filter((w) => gates()[w]);


  const scope = (): string => {
    const g = gates();
    const places = [
      g.guildIds?.length ? countText(g.guildIds.length, 'server') : null,
      g.channelIds?.length ? countText(g.channelIds.length, 'channel') : null,
    ].filter(Boolean).join(', ');
    const names = (g.authorIds ?? []).map(personName).join(', ');
    return [places || 'All archived channels', names && (g.authorsNot ? 'Except ' : 'Only ') + names].filter(Boolean).join(' · ');
  };
  const triggerSummary = () => [
    triggerView(spec().trigger.type)?.summary(spec().trigger.config) || options().find((o) => o.value === selected())?.label,
    ...which().map((w) => WHICH_LABEL[w]),
  ].filter(Boolean).join(' · ');

  return (
    <>
      <Step title="Trigger" summary={triggerSummary()}>
        <div class={styles.card}>
          <Field label="Run on">
            <Show when={!props.rule?.builtin} fallback={<span>{options().find((o) => o.value === selected())?.label}</span>}>
              <Select value={selected()} label="What starts the rule" options={options()} onChange={pickTrigger} />
            </Show>
          </Field>
          <Dynamic
            component={triggerView(spec().trigger.type)?.Editor}
            id={`rule-${props.rule?.id ?? 'new'}-trigger`}
            config={spec().trigger.config}
            onChange={(config: unknown) => props.onSpec({ trigger: { ...spec().trigger, config } })}
          />
          <Show when={!timed()}>
            <Field label="Also include">
              <div class={styles.inline}>
                <For each={whichOffered()}>
                  {(w) => (
                    <label class="cp-check">
                      <input type="checkbox" checked={gates()[w]} onChange={(e) => setGates({ [w]: e.currentTarget.checked })} />
                      {WHICH_LABEL[w]}
                    </label>
                  )}
                </For>
              </div>
            </Field>
          </Show>
        </div>
      </Step>
      <Step title="Scope" summary={scope()}>
        <div class={styles.card}>
          <Field label="Channels">
            <div class={styles.inline}>
              <Show when={!hasWhere()}><span class={styles.meta}>All archived channels</span></Show>
              <PlacePicker
                places={{ guildIds: gates().guildIds ?? [], channelIds: gates().channelIds ?? [] }}
                onChange={(p) => setGates({ guildIds: listOrUndefined(p.guildIds), channelIds: listOrUndefined(p.channelIds) })}
                guildHint="Server: all its archived channels"
              />
            </div>
          </Field>
          <Show when={!timed()}>
            <Field label="From" hint={who() !== 'anyone' && !gates().authorIds?.length ? 'Until you pick a person, anyone can match.' : undefined}>
              <div class={styles.inline}>
                <SegGroup role="radiogroup" ariaLabel="Whose messages" value={who()} onChange={chooseWho}>
                  <SegButton value="anyone" label="Anyone" size="sm" />
                  <SegButton value="only" label="Only" size="sm" />
                  <SegButton value="but" label="Anyone but" size="sm" />
                </SegGroup>
                <Show when={who() !== 'anyone'}>
                  <ChipRow items={gates().authorIds ?? []} label={personName} onRemove={removePerson}>
                    <AddPicker
                      label="Person"
                      search={searchPeople}
                      placeholder="Name or username"
                      empty="Nobody by that name in the archive."
                      onPick={(id) => setGates({ authorIds: [...(gates().authorIds ?? []), id] })}
                    />
                  </ChipRow>
                </Show>
              </div>
            </Field>
          </Show>
        </div>
      </Step>
    </>
  );
}
