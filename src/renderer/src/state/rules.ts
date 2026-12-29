// Rule editing, run history and managed switches supplied by active plugins.
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { keptRead } from '@plugin-sdk/renderer/keptRead';
import { now } from './clock';
import { api } from '@/api';
import { createEffect, createSignal, on } from 'solid-js';
import { unwrap } from 'solid-js/store';
import type { PersonMatch } from '@shared/contract';
import type { Rule, RuleInput, RulePreview, RuleRun, RuleSpec } from '@shared/rules';
import type { RuleFileFormat } from '@shared/ruleKinds/host';
import { newRuleInput } from '@shared/ruleSpec';
import { confirmDialog } from './dialogs';
import { onAppEvent } from './events';
import { keyedResource } from './keyedResource';
import { managedControl } from './managedControls';
import { keyedById } from './paged';
import { openRules } from './ui';
import { guardUnsaved } from './unsavedChanges';
import { createSetting } from '@plugin-sdk/renderer/settings';
import { SETTINGS_KEYS } from '@shared/settings';
import { textOrNull } from '@shared/normalize';

/** The rule list's filter text, restored on start. */
export const [rulesFilter, setRulesFilter] = createSetting<string>(SETTINGS_KEYS.rulesFilter, '', (v) => textOrNull(v, false) ?? '');

/** Runs listed under the open rule. */
const RUN_PAGE_SIZE = 50;
const core = api.core;

/** Refresh while the posting controls are visible, including when an old post ages out. */
export function createAutomaticPostCount() {
  const count = keyedResource(() => true, () => core.automaticPostsThisHour());
  const refresh = () => { void count.refetch(); };
  onCleanup(onAppEvent('rules-changed', refresh));
  createEffect(on(now, refresh, { defer: true }));
  return count;
}

export const rules = keptRead<Rule[]>(() => core.rules(), [], keyedById);

/** The Rules page's open page: a rule id, 'new' (picking what a new rule starts as), 'draft' (editing it), or null for none. */
export type RulePage = number | 'new' | 'draft' | null;
const [openRuleId, setOpenPage] = createSignal<RulePage>(null);
export { openRuleId };

const leaveFreely = (): Promise<boolean> => Promise.resolve(true);
/** Whether the open page may be left; the open editor asks about unsaved edits. */
let mayLeave = leaveFreely;
/** The question on screen: leaving again while it is open waits on the same answer. */
let asking: Promise<boolean> | null = null;

/**
 * Guards the open editor's unsaved edits while the calling component lives: leaving the page, closing or reloading the
 * window asks. Answering Discard calls `discard`: an editor that stays mounted (its window closed) drops the edits.
 */
export function guardRulePage(dirty: () => boolean, discard: () => void): void {
  const check = async (): Promise<boolean> => {
    if (!dirty()) return true;
    const discarded = await confirmDialog({ title: 'Unsaved changes', message: 'Discard your unsaved changes to this rule?', confirmLabel: 'Discard', danger: true });
    if (discarded) discard();
    return discarded;
  };
  mayLeave = check;
  onCleanup(() => {
    if (mayLeave === check) mayLeave = leaveFreely;
  });
  guardUnsaved(dirty, mayLeaveRulePage);
}

/** Whether the open rule page may be left (changing rules or closing); asks about unsaved edits. */
export const mayLeaveRulePage = (): Promise<boolean> => (asking ??= mayLeave().finally(() => (asking = null)));

/** Opens a page of Rules unless the open editor keeps it; false when it stays. */
export async function setOpenRuleId(page: RulePage): Promise<boolean> {
  if (page === openRuleId()) return true;
  if (!(await mayLeaveRulePage())) return false;
  setOpenPage(page);
  return true;
}

/** What a new rule starts as (the template picked). */
export const [newRuleDraft, setNewRuleDraft] = createSignal<RuleInput>(newRuleInput());

/** The stored rule whose page is open; null for a new one or none. */
const openStoredRule = (): number | null => {
  const id = openRuleId();
  return typeof id === 'number' ? id : null;
};
/** The open rule's runs; none of another rule's while they load or after they failed. */
export const ruleRuns = keyedResource(openStoredRule, (id): Promise<RuleRun[]> => core.ruleRuns(id, RUN_PAGE_SIZE));

onAppEvent('rules-changed', () => {
  void rules.refetch();
  void ruleRuns.refetch();
});
onAppEvent('privacy-changed', () => {
  void rules.refetch();
  void ruleRuns.invalidate(); // a run may quote a message now hidden
});

/** Edits typed into a new rule's draft while it was added, by the added rule's id, for its editor to open with. */
const addedEdits = new Map<number, RuleInput>();

/**
 * Adds a rule and opens it, remounting the editor on it; throws with a message for the editor. `edited` is the draft
 * edited since `input` was sent, or null: the new rule's editor opens with it, still unsaved.
 */
export async function createRule(input: RuleInput, edited: () => RuleInput | null): Promise<void> {
  const id = await core.createRule(input);
  await rules.refetch();
  const draft = edited();
  if (draft) addedEdits.set(id, draft);
  setOpenPage(id);
}

/** The edits made while rule `id` was added, once: its editor's unsaved draft. */
export function editsWhileAdded(id: number): RuleInput | null {
  const draft = addedEdits.get(id) ?? null;
  addedEdits.delete(id);
  return draft;
}

export async function saveRule(id: number, input: RuleInput): Promise<void> {
  await core.updateRule(id, input);
  await rules.refetch();
}

export async function deleteRule(id: number): Promise<void> {
  await core.deleteRule(id);
  if (openRuleId() === id) setOpenPage(null);
  await rules.refetch();
}

/** Asks, then deletes; false when the owner cancels. */
export async function confirmDeleteRule(r: Rule): Promise<boolean> {
  const ok = await confirmDialog({ title: 'Delete rule', message: `Delete the rule “${r.name}”? Its runs and alerts go with it.`, confirmLabel: 'Delete', danger: true });
  if (ok) await deleteRule(r.id);
  return ok;
}

/** Adds an off copy in the same group and opens it, once the open editor may be left. Off: a copy acting twice could double-post. */
export async function duplicateRule(r: Rule): Promise<void> {
  if (!(await mayLeaveRulePage())) return;
  const input = { ...ruleInputOf(r), name: `${r.name} (copy)`, enabled: false };
  input.spec.actions = input.spec.actions.map((a) => ({ ...a, id: crypto.randomUUID() }));
  const id = await core.createRule(input);
  if (r.group) await core.setRuleGroup([id], r.group);
  await rules.refetch();
  setOpenPage(id);
}

/** Lists `ids` under the named group; null = ungrouped. */
export async function setRuleGroup(ids: number[], group: string | null): Promise<void> {
  await core.setRuleGroup(ids, group);
  await rules.refetch();
}

/** A rule's editable fields as a plain copy, detached from the rules store. */
export function ruleInputOf(r: Rule): RuleInput {
  const { name, enabled, discordSend, spec } = unwrap(r);
  return structuredClone({ name, enabled, discordSend, spec });
}

/** Re-enabling rules re-arms them. Built-in switches toggle owning Jev features, which core synchronizes back to rules. */
export async function setRuleEnabled(r: Rule, enabled: boolean): Promise<void> {
  const control = managedControl(r);
  if (control) return control.setEnabled(enabled);
  if (r.builtin) return;
  await saveRule(r.id, { ...ruleInputOf(r), enabled });
}

/** A built-in rule can't be turned on while Jev isn't set up (it asks Jev about each message). */
export const ruleSwitchLocked = (r: Rule): boolean =>
  managedControl(r)?.locked() ?? Boolean(r.builtin);

/** People matching a typed name, for a rule's Who. */
export const findPeople = (query: string, limit: number): Promise<PersonMatch[]> => core.findPeople(query, limit);
/** Names for the people a rule already lists. */
export const peopleByIds = (ids: string[]): Promise<PersonMatch[]> => core.peopleByIds(ids);
/** Asks for the file a file action appends to; null when cancelled. */
export const pickRuleFile = (format: RuleFileFormat): Promise<string | null> => api.rules.pickFile(format);

/** Shows a rule's editor in Rules. */
export function openRule(id: number): void {
  void setOpenRuleId(id).then((opened) => opened && openRules());
}

/** Shows the new-rule starting points in Rules. */
export function startNewRule(): void {
  void setOpenRuleId('new').then((opened) => opened && openRules());
}

/** Opens a new rule's editor, starting from `draft` (a starting point's). */
export function editNewRule(draft: RuleInput = newRuleInput()): void {
  setNewRuleDraft(draft); // before the page opens: the editor starts from it
  void setOpenRuleId('draft');
}

/** Checks a draft rule's conditions on recent archived messages in its Where. */
export const rulePreview = (spec: RuleSpec): Promise<RulePreview> => core.rulePreview(unwrap(spec));
