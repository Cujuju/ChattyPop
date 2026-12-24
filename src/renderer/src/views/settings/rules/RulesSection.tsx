// Rule list in named groups, its context menus, plugin badges and the selected rule editor.
import { ruleBadges } from '@/plugins/slots';
import { For, Match, Show, Switch as Branch } from 'solid-js';
import type { Rule } from '@shared/rules';
import { mayLeaveRulePage, openRuleId, rules, rulesFilter as filter, setOpenRuleId, setRuleEnabled, setRulesFilter as setFilter, startNewRule } from '@/state/rules';
import { FloatingWindow, WindowHeader } from '@/ui/FloatingWindow';
import chrome from '@/ui/WindowChrome.module.css';
import { RULES_SECTION, openContextMenu, rulesOpen, setRulesOpen } from '@/state/ui';
import { createAction } from '@/ui/action';
import { countText } from '@/ui/format';
import { Select } from '@/ui/Select';
import { RailAddFoot, railAddText, type RailAdd } from '../RailAdd';
import { ErrorNote, Page, SettingsButton } from '../SettingsLayout';
import { RuleSwitch } from './fields';
import { NewRule } from './NewRule';
import { RuleEditor } from './RuleEditor';
import { byName, ruleGroups, ruleMenu, separatorMenu } from './ruleMenus';
import { ruleLine } from './summaries';
import styles from './Rules.module.css';

/** Picker values for the new-rule pages (narrow windows). */
const NEW = 'new';
const DRAFT = 'draft';
/** Starts a rule from the list's foot, or beside the picker in a narrow window. */
const NEW_RULE: RailAdd = { label: 'New rule', onClick: () => startNewRule() };

/** One rule in the list: name, what it matches → does, unread alerts, and its switch. */
function RuleItem(props: { rule: Rule; current: boolean; onToggle: (on: boolean) => void; onMenu?: (e: MouseEvent) => void }) {
  const r = () => props.rule;
  return (
    <li class={styles.item} data-current={props.current} data-off={!r().enabled} data-error={!!r().error} onContextMenu={(e) => props.onMenu?.(e)}>
      <button type="button" class={styles.itemButton} aria-current={props.current || undefined} title={r().error ?? ruleLine(r())} onClick={() => setOpenRuleId(r().id)}>
        <span class={styles.itemName}>{r().name}</span>
        <span class={styles.itemLine}>{r().error ? "Can't run" : ruleLine(r())}</span>
      </button>
      {ruleBadges(r())}
      <RuleSwitch rule={r()} checked={r().enabled} onChange={props.onToggle} />
    </li>
  );
}

export function RulesDialog() {
  const close = async (): Promise<void> => {
    if (await mayLeaveRulePage()) setRulesOpen(false);
  };
  return (
    <FloatingWindow id={RULES_SECTION} open={rulesOpen()} class={`${chrome.dialog} ${styles.dialog}`} aria-labelledby="rules-title" onClose={close}>
      <WindowHeader title="Rules" titleId="rules-title" classes={chrome} closeLabel="Close rules" onClose={close} />
      <Show when={rulesOpen()}><RulesWorkspace /></Show>
    </FloatingWindow>
  );
}

/** Phone Settings owns the page heading and back navigation. */
export function RulesSection() {
  return <Page id={RULES_SECTION} title="Rules" lede={countText(rules().length, 'rule')}><RulesWorkspace /></Page>;
}

/** Lists filtered ungrouped owner rules, each named group, then built-ins, with switches beside one editor. Narrow windows replace lists with pickers. */
function RulesWorkspace() {
  const toggling = createAction();
  const current = (): number | typeof NEW | typeof DRAFT | null => {
    const id = openRuleId();
    return id === NEW || id === DRAFT ? id : (rules().find((r) => r.id === id)?.id ?? null);
  };
  /** Yours or built in, by name. */
  const sorted = (builtin: boolean): Rule[] =>
    rules().filter((r) => !!r.builtin === builtin).sort((a, b) => byName(a.name, b.name));
  /** The owner's named groups, by name. */
  const groupNames = (): string[] => ruleGroups(rules());
  const shown = (builtin: boolean): Rule[] => {
    const words = filter().toLowerCase().split(/\s+/).filter(Boolean);
    return sorted(builtin).filter((r) => words.every((w) => `${r.name} ${ruleLine(r)}`.toLowerCase().includes(w)));
  };
  const toggle = (r: Rule, on: boolean): void => void toggling.run(() => setRuleEnabled(r, on));
  /** Owner rules open their menu; built-ins have none. */
  const group = (label: string, items: () => Rule[], onMenu?: (e: MouseEvent) => void) => (
    <Show when={items().length}>
      <li class={styles.group} onContextMenu={(e) => onMenu?.(e)}>{label}</li>
      <For each={items()}>
        {(r) => (
          <RuleItem
            rule={r}
            current={current() === r.id}
            onToggle={(on) => toggle(r, on)}
            onMenu={r.builtin ? undefined : (e) => openContextMenu(e, ruleMenu(r, groupNames()))}
          />
        )}
      </For>
    </Show>
  );
  const members = (name: string): Rule[] => sorted(false).filter((r) => r.group === name);

  return (
    <div class={styles.body} data-section="rules">
      {/* Above the layout: a narrow page hides the rail. */}
      <ErrorNote error={rules.failure && `Couldn't load the rules: ${rules.failure}`} />
      <div class={styles.layout}>
        <nav class={styles.rail} aria-label="Rules">
          <input
            class={styles.filter}
            type="search"
            placeholder="Filter rules"
            aria-label="Filter rules"
            value={filter()}
            onInput={(e) => void setFilter(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && filter()) {
                e.preventDefault();
                void setFilter('');
              }
            }}
          />
          <ul class={styles.list}>
            <Show when={current() === NEW || current() === DRAFT}>
              <li class={styles.item} data-current="true">
                <span class={styles.itemButton}>
                  <span class={styles.itemName}>New rule</span>
                  <span class={styles.itemLine}>{current() === NEW ? 'Pick a starting point' : 'Not saved yet'}</span>
                </span>
              </li>
            </Show>
            <Show when={filter() && !shown(false).length && !shown(true).length}>
              <li class={styles.empty}>No matching rules.</li>
            </Show>
            {group('Your rules', () => shown(false).filter((r) => !r.group))}
            <For each={groupNames()}>
              {(name) =>
                group(name, () => shown(false).filter((r) => r.group === name), (e) =>
                  openContextMenu(e, separatorMenu(name, members(name).map((r) => r.id))),
                )
              }
            </For>
            {group('Built in', () => shown(true))}
          </ul>
          <Show when={toggling.error()}>
            <p class={`cp-note cp-note-error ${styles.listError}`} role="alert">
              {toggling.error()}
            </p>
          </Show>
          <RailAddFoot add={NEW_RULE} />
        </nav>
        <div class={styles.picker}>
          <Select
            value={String(current() ?? '')}
            label="Rule"
            options={[
              { value: '', label: 'Pick a rule' },
              ...(current() === NEW || current() === DRAFT ? [{ value: String(current()), label: 'New rule' }] : []),
              ...[...sorted(false), ...sorted(true)].map((r) => ({ value: String(r.id), label: r.name })),
            ]}
            onChange={(v) => setOpenRuleId(v === NEW || v === DRAFT ? v : v ? Number(v) : null)}
          />
          <SettingsButton onClick={NEW_RULE.onClick}>{railAddText(NEW_RULE)}</SettingsButton>
        </div>
        {/* Keyed on the rule: refreshed run counts must not remount the page and drop unsaved edits. */}
        <Branch fallback={<p class={styles.empty}>Pick a rule to edit it, or add one.</p>}>
          <Match when={current() === NEW || (rules.loaded && !rules().length && !current())}>
            <NewRule />
          </Match>
          <Match when={current() === DRAFT}>
            <RuleEditor ruleId={null} onClose={() => setOpenRuleId(null)} />
          </Match>
          <Match when={typeof current() === 'number' && current()} keyed>
            {(id) => <RuleEditor ruleId={id as number} onClose={() => setOpenRuleId(null)} />}
          </Match>
        </Branch>
      </div>
    </div>
  );
}
