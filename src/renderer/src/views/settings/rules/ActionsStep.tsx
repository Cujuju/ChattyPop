// Ordered rule actions and compatible kind selection.
import { DISCORD_POSTS_PER_HOUR_MAX } from '@shared/discord';
import { createAutomaticPostCount } from '@/state/rules';
import { coverageText } from '@/plugins/presentation';
import { For, Index, Show, createSignal, untrack } from 'solid-js';
import { NEW_RULE_LIMIT } from '@shared/ruleLimit';
import { LimitField } from './LimitField';
import { Switch } from '@/ui/Switch';
import { ruleKind, ruleKinds } from '@shared/ruleKinds';
import { actsAsYou, actionInfo, actionsText, recordedKind, type RuleAction, type RuleSpec } from '@shared/rules';
import { newRuleAction } from '@shared/ruleSpec';
import { timedCoverText, type TimedTrigger } from '@shared/ruleTime';
import { actsAsYouNotes, kindOffered } from '@/plugins/slots';
import { Icon } from '@/ui/icons';
import { kindView } from './kinds';
import { ActionBody } from './ActionBody';
import { Field, Step } from './fields';
import { AddPicker } from './pickers';
import styles from './Rules.module.css';

function AutomaticPostCount() {
  const posts = createAutomaticPostCount();
  return (
    <span class={styles.hint}>
      <Show when={posts()} fallback={posts.failure}>
        {(count) => <>{count().posted} messages posted · {count().attempts} of {DISCORD_POSTS_PER_HOUR_MAX} attempts in the last hour across all plugins. Includes reactions and failed sends. Edits are free.</>}
      </Show>
    </span>
  );
}

/** Ordered actions followed by the rule-wide limit and posting permission. */
export function ActionsStep(props: {
  spec: RuleSpec;
  timed: TimedTrigger | null;
  discordSend: boolean;
  onDiscordSend: (on: boolean) => void;
  onLimit: (limit: RuleSpec['limit']) => void;
  onChange: (actions: RuleAction[]) => void;
}) {
  const cover = (): string | undefined => (props.timed ? timedCoverText(props.timed, coverageText().window) : undefined);
  const target = () => props.timed ? 'window' : 'message';
  const kinds = () => ruleKinds('actions').filter((k) => k.targets.includes(target()) && kindOffered(k.type));
  const incompatible = (type: string): boolean => ruleKind('actions', type)?.targets.includes(target()) === false;
  const permissionVisible = () => props.spec.actions.some(actsAsYou) || props.discordSend;
  const hint = (type: string): string =>
    (props.timed ? kindView('actions', type)?.windowHint : null) ?? actionInfo(type).hint;
  /** An action’s one-line summary while collapsed; cover is a timed rule’s fixed range. */
  const actionSummary = (a: RuleAction, cover?: string): string =>
    kindView('actions', a.type)?.summary(a.config, cover) ??
    actionInfo(a.type).hint;
  // The first action starts open; one added opens so its fields can be filled.
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(untrack(() => new Set(props.spec.actions.slice(0, 1).map((a) => a.id))));
  const isOpen = (id: string): boolean => opened().has(id);
  const toggle = (id: string): void => {
    const next = new Set(opened());
    if (!next.delete(id)) next.add(id);
    setOpened(next);
  };
  const replace = (a: RuleAction): void => props.onChange(props.spec.actions.map((x) => (x.id === a.id ? a : x)));
  const remove = (id: string): void => props.onChange(props.spec.actions.filter((x) => x.id !== id));
  const move = (i: number, by: -1 | 1): void => {
    const next = [...props.spec.actions];
    const [moved] = next.splice(i, 1);
    if (!moved) return;
    next.splice(i + by, 0, moved);
    props.onChange(next);
  };
  const add = (kind: string): void => {
    const a = newRuleAction(kind);
    setOpened(new Set([...opened(), a.id]));
    props.onChange([...props.spec.actions, a]);
  };

  return (
    <Step title="Actions" summary={actionsText(props.spec.actions)}>
      {/* Position-based action rows preserve focus during edits. */}
      <Index each={props.spec.actions}>
        {(a, i) => (
          <div class={styles.action} data-open={isOpen(a().id)}>
            <div class={styles.actionHead}>
              <button
                type="button"
                class={styles.actionToggle}
                aria-expanded={isOpen(a().id)}
                onClick={() => toggle(a().id)}
              >
                <span class="cp-chevron" aria-hidden="true" />
                <span class={styles.actionTitle}>{actionInfo(recordedKind(a())).label}</span>
                <Show when={!isOpen(a().id)}>
                  <span class={styles.actionSum}>{actionSummary(a(), cover())}</span>
                </Show>
              </button>
              <Show when={props.spec.actions.length > 1}>
                <button
                  type="button"
                  class={styles.iconButton}
                  aria-label="Move up"
                  title="Move up"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <Icon name="arrowUp" />
                </button>
                <button
                  type="button"
                  class={styles.iconButton}
                  aria-label="Move down"
                  title="Move down"
                  disabled={i === props.spec.actions.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <Icon name="arrowDown" />
                </button>
              </Show>
              <button
                type="button"
                class={styles.iconButton}
                aria-label={`Remove ${actionInfo(recordedKind(a())).label}`}
                title="Remove"
                onClick={() => remove(a().id)}
              >
                <Icon name="close" />
              </button>
            </div>
            <Show when={incompatible(a().type)}>
              <p class={styles.warn} role="alert">This action cannot run with this trigger. Remove it or change the trigger.</p>
            </Show>
            <Show when={isOpen(a().id)}>
              <div class={styles.actionBody}>
                <ActionBody action={a()} spec={props.spec} cover={cover()} onChange={replace} />
              </div>
            </Show>
          </div>
        )}
      </Index>
      <div class={styles.inline}>
        <AddPicker
          label="Add action"
          options={() => kinds().map((k) => ({ value: k.type, label: k.label, note: hint(k.type) }))}
          placeholder="Action"
          onPick={add}
        />
        <Show when={!props.spec.actions.length}>
          <span class={styles.meta}>A rule needs at least one action.</span>
        </Show>
      </div>
      <Show when={!props.timed || permissionVisible()}>
        <div class={styles.card}>
          <Show when={!props.timed}>
            <Show when={props.spec.limit} fallback={
              <Field label="Run limit">
                <div class={styles.inline}>
                  <span>Every match</span>
                  <button type="button" class={styles.addChip} onClick={() => props.onLimit(NEW_RULE_LIMIT)}>Set limit</button>
                </div>
              </Field>
            }>
              {(limit) => <LimitField id="rule-limit" limit={limit()} onChange={props.onLimit} />}
            </Show>
          </Show>
          <Show when={permissionVisible()}>
            <Field label="Post to Discord as you" for="rule-discord-send">
              <div class={styles.inline}>
                <Switch id="rule-discord-send" checked={props.discordSend} onChange={props.onDiscordSend} />
                <AutomaticPostCount />
                <For each={actsAsYouNotes()}>{(Note) => <Note />}</For>
              </div>
              <p class={styles.warn} role="note">
                Discord may ban your account for automated posts.
              </p>
            </Field>
          </Show>
        </div>
      </Show>
    </Step>
  );
}
