import { onCleanup } from '@plugin-sdk/renderer/containment';
import { Show, createSignal } from 'solid-js';
import { patternName, textPatternOrEmpty } from '@cujuju/solidjs-pattern-workshop/engine';
import { contentLabels } from '@shared/messageContent';
import type { Rule, RuleInput, RuleSpec } from '@shared/rules';
import { timedTriggerText, type TimedTrigger } from '@shared/ruleTime';
import {
  createRule,
  editsWhileAdded,
  guardRulePage,
  newRuleDraft,
  ruleInputOf,
  rules,
  saveRule,
  setRuleEnabled,
} from '@/state/rules';
import { createAction, submitDraft } from '@/ui/action';
import { openMenuAt } from '@/state/ui';
import { ruleMenu, ruleGroups } from './ruleMenus';
import { Icon } from '@/ui/icons';
import { ActionsStep } from './ActionsStep';
import { GatesStep } from './GatesStep';
import { RuleSwitch } from './fields';
import { MatchStep } from './MatchStep';
import { RuleActivity } from './RuleActivity';
import { DAY_NAMES } from './summaries';
import styles from './Rules.module.css';

/** A rule's name when the owner leaves it empty: when it runs if timed, else from what it matches, else what it does. */
function nameFor(input: RuleInput): string {
  const { trigger, match, narrow, actions } = input.spec;
  if (trigger.type === 'timed') return timedTriggerText(trigger.config as TimedTrigger, DAY_NAMES);
  const text = match.find((p) => p.type === 'text')?.config as import('@shared/ruleKinds/host').TextConfig | undefined;
  const meaning = match.find((p) => p.type === 'meaning')?.config as string | undefined;
  const jev = match.find((p) => p.type === 'jev')?.config as
    import('@shared/jevQuestion').CustomJevQuestion | undefined;
  const contents = narrow.find((p) => p.type === 'contains')?.config as
    import('@shared/messageContent').ContentKind[] | undefined;
  return (
    (text ? patternName(textPatternOrEmpty(text)) : '') ||
    meaning?.trim() ||
    jev?.question.trim() ||
    contentLabels(contents ?? []) ||
    // An empty keyword or question field is not “every message”.
    (actions.length && !match.length ? 'Every message' : 'New rule')
  );
}

/** Sorts an object's keys, so the same fields set in another order serialize alike. */
const sortedKeys = (_key: string, v: unknown): unknown =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v;
/** Its editable fields but `enabled`, which the rule's switch saves at once. */
const fieldsOf = (input: RuleInput): string => JSON.stringify({ ...input, enabled: null }, sortedKeys);

/** One rule as a page: name, trigger, scope, conditions, actions and recent runs. `ruleId` null edits the draft. */
export function RuleEditor(props: { ruleId: number | null; onClose: () => void }) {
  const stored = (): Rule | null =>
    props.ruleId === null ? null : (rules().find((r) => r.id === props.ruleId) ?? null);
  const first = stored();
  const [saved, setSaved] = createSignal<RuleInput>(first ? ruleInputOf(first) : structuredClone(newRuleDraft()));
  // A rule just added opens with the edits typed while it was added, unsaved.
  const [input, setInput] = createSignal<RuleInput>((first && editsWhileAdded(first.id)) || structuredClone(saved()));
  const timed = (): TimedTrigger | null =>
    input().spec.trigger.type === 'timed' ? (input().spec.trigger.config as TimedTrigger) : null;
  const dirty = (): boolean => fieldsOf(input()) !== fieldsOf(saved());
  const setSpec = (patch: Partial<RuleSpec>): void => {
    setInput((cur) => ({ ...cur, spec: { ...cur.spec, ...patch } }));
  };
  const action = createAction();
  const { busy, error } = action;
  // Revert remounts the steps to reset their view state.
  const [generation, setGeneration] = createSignal(1);
  /** Whether an add in flight takes this draft's newer edits to the added rule: not once they're dropped or the page is gone. */
  let carriesEdits = false;
  onCleanup(() => (carriesEdits = false));
  const revert = (): void => {
    carriesEdits = false;
    setInput(structuredClone(saved()));
    setGeneration(generation() + 1);
  };
  guardRulePage(dirty, revert);

  const enabled = (): boolean => stored()?.enabled ?? input().enabled;
  const setEnabled = (on: boolean): void => {
    const r = stored();
    if (r) void action.run(() => setRuleEnabled(r, on));
    else setInput((cur) => ({ ...cur, enabled: on }));
  };

  const save = (e: SubmitEvent): void => {
    e.preventDefault();
    const r = stored();
    const sent = submitDraft(input, setInput);
    const next = { ...sent.value, name: sent.value.name.trim() || nameFor(sent.value), enabled: enabled() };
    void action.run(async () => {
      if (!r) {
        carriesEdits = true;
        return createRule(next, () => (carriesEdits && !sent.settle(next) ? input() : null));
      }
      await saveRule(r.id, next);
      setSaved(structuredClone(next));
      sent.settle(next);
    });
  };

  return (
    <form class={styles.editor} aria-label={stored() ? `Edit rule ${stored()!.name}` : 'New rule'} onSubmit={save}>
      <div class={styles.editorHead}>
        <input
          class={styles.nameInput}
          type="text"
          aria-label="Rule name"
          placeholder={nameFor(input())}
          value={input().name}
          onInput={(e) => setInput((cur) => ({ ...cur, name: e.currentTarget.value }))}
        />
        {/* A saved rule's switch is in the list; this one shows only for a draft or when the list is hidden. */}
        <span class={styles.headSwitch} data-draft={!stored()}>
          <RuleSwitch rule={stored()} checked={enabled()} disabled={busy()} onChange={setEnabled} />
        </span>
        <div class={styles.editorActions}>
          <Show
            when={stored()}
            fallback={
              <>
                <button type="button" class="cp-button" onClick={() => props.onClose()}>
                  Cancel
                </button>
                <button type="submit" class="cp-primary" disabled={busy()}>
                  Add rule
                </button>
              </>
            }
          >
            {(r) => (
              <>
                <Show when={!r().builtin}>
                  <button
                    type="button"
                    class="cp-button cp-icon-button"
                    aria-label="Rule options"
                    title="Rule options"
                    aria-haspopup="menu"
                    disabled={busy()}
                    onClick={(e) => openMenuAt(e.currentTarget, ruleMenu(r(), ruleGroups(rules())))}
                  >
                    <Icon name="more" />
                  </button>
                </Show>
                <Show when={dirty()}>
                  <button type="button" class="cp-button" disabled={busy()} onClick={revert}>Revert</button>
                </Show>
                <button type="submit" class="cp-primary" disabled={busy() || !dirty()}>Save</button>
              </>
            )}
          </Show>
        </div>
      </div>
      <Show when={error() ?? stored()?.error}>
        {(e) => (
          <p class={`cp-error ${styles.editorError}`} role="alert">
            {e()}
          </p>
        )}
      </Show>
      <div class={styles.editorScroll}>
        <Show when={generation()} keyed>
          <GatesStep input={input()} rule={stored()} onSpec={setSpec} />
          <Show when={!timed()}>
            <MatchStep input={input()} rule={stored()} onSpec={setSpec} />
          </Show>
          <ActionsStep
            spec={input().spec}
            timed={timed()}
            discordSend={input().discordSend}
            onDiscordSend={(discordSend) => setInput((cur) => ({ ...cur, discordSend }))}
            onLimit={(limit) => setSpec({ limit })}
            onChange={(actions) => setSpec({ actions })}
          />
        </Show>
        <Show when={stored()}>{(r) => <RuleActivity rule={r()} />}</Show>
      </div>
    </form>
  );
}
