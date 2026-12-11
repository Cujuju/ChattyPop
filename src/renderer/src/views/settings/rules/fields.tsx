import { For, Show, createSignal, createUniqueId, type JSX } from 'solid-js';
import type { Rule } from '@shared/rules';
import { ruleSwitchLocked } from '@/state/rules';
import { Icon } from '@/ui/icons';
import { Switch } from '@/ui/Switch';
import styles from './Rules.module.css';

/**
 * A section of the rule page: a title that collapses it, then its card(s). `note` shows beside the title;
 * `summary`, while collapsed, says what the section holds. Collapsed content stays mounted, keeping its state.
 */
export function Step(props: { title: string; note?: string; summary?: string; children: JSX.Element }) {
  const [open, setOpen] = createSignal(true);
  const bodyId = createUniqueId();
  const note = (): string | undefined => (open() ? props.note : (props.summary ?? props.note));
  return (
    <section class={styles.step} aria-label={props.title} data-open={open()}>
      <div class={styles.stepHead}>
        <h3 class={styles.stepTitle}>
          <button type="button" class={styles.stepToggle} aria-expanded={open()} aria-controls={bodyId} onClick={() => setOpen(!open())}>
            <span class="cp-chevron" aria-hidden="true" />
            {props.title}
          </button>
        </h3>
        <Show when={note()}>
          <span class={styles.stepSum}>{note()}</span>
        </Show>
      </div>
      <div id={bodyId} class={styles.stepBody} hidden={!open()}>
        {props.children}
      </div>
    </section>
  );
}

/** An option a step offers but doesn't show until added. */
export interface AddOn {
  label: string;
  hint?: string;
  onAdd: () => void;
}

/** A card's last band: a `+` button per option not added yet. Renders nothing when all are added. */
export function AddOns(props: { items: AddOn[]; note?: JSX.Element }) {
  return (
    <Show when={props.items.length || props.note}>
      <div class={styles.addOns}>
        <For each={props.items}>
          {(it) => (
            <button type="button" class={styles.addChip} title={it.hint} onClick={() => it.onAdd()}>
              + {it.label}
            </button>
          )}
        </For>
        <Show when={props.note}>
          <span class={styles.meta}>{props.note}</span>
        </Show>
      </div>
    </Show>
  );
}

/** Options added but not filled in yet: shown though their value is still empty. Keys are a step's own names. */
export function createAdded() {
  const [keys, setKeys] = createSignal<ReadonlySet<string>>(new Set());
  return {
    has: (key: string): boolean => keys().has(key),
    add: (key: string): void => void setKeys(new Set([...keys(), key])),
    drop: (key: string): void => void setKeys(new Set([...keys()].filter((k) => k !== key))),
  };
}

/** A rule's on/off switch; locked rules say why. */
export function RuleSwitch(props: { rule: Rule | null; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const locked = () => !!props.rule && ruleSwitchLocked(props.rule);
  return (
    <Switch
      checked={props.checked}
      disabled={props.disabled || locked()}
      label={props.rule ? `Run ${props.rule.name}` : 'Rule on'}
      title={locked() ? (props.rule!.error ?? 'Needs Jev: set it up in Settings → Jev') : props.checked ? 'On' : 'Off'}
      onChange={props.onChange}
    />
  );
}

/**
 * A labelled row in a step's card: the label column, then the controls and an optional hint under them.
 * `onRemove` adds a remove button; `removeLabel` names it for assistive tech.
 */
export function Field(props: {
  label: JSX.Element;
  hint?: JSX.Element;
  for?: string;
  tone?: 'narrow';
  onRemove?: () => void;
  removeLabel?: string;
  children: JSX.Element;
}) {
  return (
    <div class={styles.field} data-tone={props.tone}>
      <Show when={props.for} fallback={<div class={styles.fieldLabel}>{props.label}</div>}>
        <label class={styles.fieldLabel} for={props.for}>
          {props.label}
        </label>
      </Show>
      <div class={styles.fieldBody}>
        {props.children}
        <Show when={props.hint}>
          <p class={styles.hint}>{props.hint}</p>
        </Show>
      </div>
      <Show when={props.onRemove}>
        {(remove) => (
          <button
            type="button"
            class={styles.fieldRemove}
            aria-label={props.removeLabel ?? 'Remove'}
            title="Remove"
            onClick={() => remove()()}
          >
            <Icon name="close" />
          </button>
        )}
      </Show>
    </div>
  );
}

/** "or" between match fields: any one of them is enough. */
export const Or = () => <div class={styles.or}>or</div>;

export interface CheckItem<T> {
  id: T;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/** Inline checkbox chips; `chosen` in tick order. */
export function Checks<T extends string | number>(props: { items: CheckItem<T>[]; chosen: readonly T[]; onChange: (ids: T[]) => void }) {
  const toggle = (id: T, on: boolean): void => props.onChange(on ? [...props.chosen, id] : props.chosen.filter((x) => x !== id));
  return (
    <div class={styles.chips}>
      <For each={props.items}>
        {(it) => (
          <label class={styles.checkChip} title={it.hint}>
            <input type="checkbox" checked={props.chosen.includes(it.id)} disabled={it.disabled} onChange={(e) => toggle(it.id, e.currentTarget.checked)} />
            {it.label}
          </label>
        )}
      </For>
    </div>
  );
}

/** Drops an empty list, so an unset gate or narrowing doesn't narrow. */
export const listOrUndefined = <T,>(v: T[]): T[] | undefined => (v.length ? v : undefined);

/** A count badge on a rules-list row (unread alerts): the accent is reserved for unread. */
export const RuleBadge = (props: { children: JSX.Element; title?: string }) => (
  <span class={styles.badge} title={props.title}>
    {props.children}
  </span>
);
