// Rule trigger selection, message gates and Discord permissions.
import { Dynamic } from 'solid-js/web';
import { For, Show, createResource, createSignal } from 'solid-js';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import { ruleKind, ruleKinds } from '@shared/ruleKinds';
import { NEW_RULE_LIMIT, ruleLimitText } from '@shared/ruleLimit';
import { actsAsYou, type Rule, type RuleGates, type RuleInput, type RuleSpec, type RuleTrigger } from '@shared/rules';
import { findPeople, peopleByIds } from '@/state/rules';
import { actsAsYouNotes, kindOffered } from '@/plugins/slots';
import { countText } from '@/ui/format';
import { Select } from '@/ui/Select';
import { Switch } from '@/ui/Switch';
import { triggerView } from './kinds';
import { AddOns, Field, Step, createAdded, listOrUndefined, type AddOn } from './fields';
import { AddPicker, ChipRow, type PickOption } from './pickers';
import { PlacePicker } from '../PlacePicker';
import { LimitField } from './LimitField';
import styles from './Rules.module.css';

type Who = 'anyone' | 'only' | 'but';
type Which = 'edits' | 'missed';
/** People offered per search. */
const PEOPLE_SHOWN = 20;
/** The Also chips, by the gate each turns on. */
const WHICH_LABEL: Record<Which, string> = { edits: 'Edited messages', missed: 'Missed while closed' };

/** When: what starts the rule, then the where, who, which-messages and limit options added to it, and permission to post as the owner. */
export function GatesStep(props: {
  input: RuleInput;
  rule: Rule | null;
  onSpec: (patch: Partial<RuleSpec>) => void;
  onDiscordSend: (on: boolean) => void;
}) {
  const spec = () => props.input.spec;
  const gates = () => spec().gates;
  const setGates = (patch: Partial<RuleGates>): void => props.onSpec({ gates: { ...gates(), ...patch } });
  const added = createAdded();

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
  const setTrigger = (trigger: RuleTrigger): void => {
    // A timed rule acts on a stretch of time; message matches and author gates no longer apply.
    if (ruleKind('triggers', trigger.type)?.event === 'window')
      return props.onSpec({
        trigger,
        match: [],
        narrow: [],
        limit: undefined,
        gates: { ...gates(), authorIds: undefined, authorsNot: undefined, edits: false, missed: false },
      });
    // Jev matching and edits require the message trigger; switching away removes those settings.
    props.onSpec({
      trigger,
      match: spec().match.filter((p) => trigger.type === MESSAGE_TRIGGER || !ruleKind('match', p.type)?.asksJev),
      gates: { ...gates(), edits: trigger.type === MESSAGE_TRIGGER && gates().edits },
    });
  };
  const pickTrigger = (value: string): void => {
    if (value === selected()) return;
    const choice = options().find((o) => o.value === value);
    if (choice) setTrigger({ type: choice.type, config: choice.create() });
  };

  const hasWhere = (): boolean => !!(gates().guildIds?.length || gates().channelIds?.length);
  const removeWhere = (): void => {
    added.drop('where');
    setGates({ guildIds: undefined, channelIds: undefined });
  };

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
  const personName = (id: string): string => people().find((p) => p.id === id)?.name ?? id;
  const searchPeople = async (q: string): Promise<PickOption[]> =>
    (await findPeople(q, PEOPLE_SHOWN))
      .filter((p) => !gates().authorIds?.includes(p.id))
      .map((p) => ({ value: p.id, label: p.name, hint: p.username ?? undefined }));

  /** The Also gates this trigger allows: edits need the message trigger. */
  const whichOffered = (): Which[] => [...(spec().trigger.type === MESSAGE_TRIGGER ? ['edits' as const] : []), 'missed'];
  const which = (): Which[] => whichOffered().filter((w) => gates()[w]);

  const posts = (): boolean => spec().actions.some(actsAsYou);

  const addOns = (): AddOn[] => [
    ...(hasWhere() || added.has('where') ? [] : [{ label: 'Where', hint: 'Only some servers or channels', onAdd: () => added.add('where') }]),
    ...(timed() || who() !== 'anyone' ? [] : [{ label: 'Who', hint: 'Only, or all but, some people', onAdd: () => chooseWho('only') }]),
    ...(timed()
      ? []
      : whichOffered()
          .filter((w) => !gates()[w])
          .map((w) => ({ label: WHICH_LABEL[w], onAdd: () => setGates({ [w]: true }) }))),
    ...(timed() || spec().limit ? [] : [{ label: 'Limit', hint: 'At most so many runs a minute, hour or day', onAdd: () => props.onSpec({ limit: NEW_RULE_LIMIT }) }]),
  ];

  /** What the collapsed step says: the trigger, then each option set. */
  const summary = (): string => {
    const g = gates();
    const places = [
      g.guildIds?.length ? countText(g.guildIds.length, 'server') : null,
      g.channelIds?.length ? countText(g.channelIds.length, 'channel') : null,
    ].filter(Boolean);
    const names = (g.authorIds ?? []).map(personName).join(', ');
    return [
      options().find((o) => o.value === selected())?.label,
      places.length ? `in ${places.join(', ')}` : null,
      names ? `${g.authorsNot ? 'not from' : 'from'} ${names}` : null,
      ...which().map((w) => WHICH_LABEL[w].toLowerCase()),
      spec().limit ? `at most ${ruleLimitText(spec().limit!)}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  };

  return (
    <Step title="When" summary={summary()}>
      <div class={styles.card}>
        <Show when={!props.rule?.builtin}>
          <Field label="Starts on">
            <Select value={selected()} label="What starts the rule" options={options()} onChange={pickTrigger} />
          </Field>
        </Show>
        <Dynamic
          component={triggerView(spec().trigger.type)?.Editor}
          id={`rule-${props.rule?.id ?? 'new'}-trigger`}
          config={spec().trigger.config}
          onChange={(config: unknown) => props.onSpec({ trigger: { ...spec().trigger, config } })}
        />
        <Show when={hasWhere() || added.has('where')}>
          <Field label="Where" removeLabel="Remove Where: every archived channel" onRemove={removeWhere}>
            <PlacePicker
              places={{ guildIds: gates().guildIds ?? [], channelIds: gates().channelIds ?? [] }}
              onChange={(p) => setGates({ guildIds: listOrUndefined(p.guildIds), channelIds: listOrUndefined(p.channelIds) })}
              guildHint="Server: all its archived channels"
            />
          </Field>
        </Show>
        <Show when={!timed() && who() !== 'anyone'}>
          <Field label="Who" removeLabel="Remove Who: anyone's messages" onRemove={() => chooseWho('anyone')}>
            <div class={styles.inline}>
              <SegGroup role="radiogroup" ariaLabel="Whose messages" value={who()} onChange={chooseWho}>
                <SegButton value="only" label="Only" size="sm" />
                <SegButton value="but" label="Anyone but" size="sm" />
              </SegGroup>
              <ChipRow items={gates().authorIds ?? []} label={personName} onRemove={removePerson}>
                <AddPicker
                  label="Person"
                  search={searchPeople}
                  placeholder="Name or username"
                  empty="Nobody by that name in the archive."
                  onPick={(id) => setGates({ authorIds: [...(gates().authorIds ?? []), id] })}
                />
              </ChipRow>
            </div>
          </Field>
        </Show>
        <Show when={!timed() && which().length}>
          <Field label="Also">
            <ChipRow items={which()} label={(w) => WHICH_LABEL[w]} onRemove={(w) => setGates({ [w]: false })} />
          </Field>
        </Show>
        <Show when={!timed() && spec().limit}>
          {(limit) => (
            <LimitField id={`rule-${props.rule?.id ?? 'new'}-limit`} limit={limit()} onChange={(l) => props.onSpec({ limit: l })} />
          )}
        </Show>
        <Show when={posts() || props.input.discordSend}>
          <Field label="Post to Discord as you" for="rule-discord-send">
            <div class={styles.inline}>
              <Switch id="rule-discord-send" checked={props.input.discordSend} onChange={props.onDiscordSend} />
              <span>{props.input.discordSend ? 'Allowed' : 'Not allowed'}</span>
              <For each={actsAsYouNotes()}>{(Note) => <Note />}</For>
            </div>
            <p class={styles.warn} role="note">
              Automated posting from a user account can get it banned.
            </p>
          </Field>
        </Show>
        <AddOns items={addOns()} />
      </div>
    </Step>
  );
}
