// Rule editing, run history and managed switches supplied by active plugins.
import { containedRoot, onCleanup } from '@plugin-sdk/renderer/containment';
import { api } from '@/api';
import type { ContentKind } from '@shared/messageContent';
import type { PatternPreview, TextMatch } from '@shared/keywordPattern';
import { createResource, createSignal } from 'solid-js';
import { unwrap } from 'solid-js/store';
import type { PersonMatch } from '@shared/contract';
import { type Rule, type RuleInput, type RulePlaces, type RuleRun } from '@shared/rules';
import type { RuleFileFormat } from '@shared/ruleKinds/host';
import { newRuleInput } from '@shared/ruleSpec';
import { confirmDialog } from './dialogs';
import { onAppEvent } from './events';
import { managedControl } from './managedControls';
import { keyedById } from './paged';
import { openSettingsAt } from './ui';
import { guardUnsaved } from './unsavedChanges';
import { createSetting } from '@plugin-sdk/renderer/settings';
import { SETTINGS_KEYS } from '@shared/settings';
import { textOrNull } from '@shared/normalize';

/** The rule list's filter text, restored on start. */
export const [rulesFilter, setRulesFilter] = createSetting<string>(SETTINGS_KEYS.rulesFilter, '', (v) => textOrNull(v, false) ?? '');

/** Runs listed under the open rule. */
const RUN_PAGE_SIZE = 50;
/** Settings' tab id for the Rules page. */
export const RULES_SECTION = 'rules';
const core = api.core;

export const [rules, { refetch: refetchRules }] = containedRoot(() => createResource<Rule[]>(() => core.rules(), {
  initialValue: [],
  storage: keyedById,
}));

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
 * window asks. Answering Discard calls `discard`: an editor that stays mounted (Settings closed over it) drops the edits.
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

/** Whether the open rule page may be left (Settings switching tab or closing); asks about unsaved edits. */
export const mayLeaveRulePage = (): Promise<boolean> => (asking ??= mayLeave().finally(() => (asking = null)));

/** Opens a page of Settings → Rules unless the open editor keeps it; false when it stays. */
export async function setOpenRuleId(page: RulePage): Promise<boolean> {
  if (page === openRuleId()) return true;
  if (!(await mayLeaveRulePage())) return false;
  setOpenPage(page);
  return true;
}

/** What a new rule starts as (the template picked). */
export const [newRuleDraft, setNewRuleDraft] = createSignal<RuleInput>(newRuleInput());

export const [ruleRuns, { refetch: refetchRuns }] = containedRoot(() => createResource(
  () => {
    const id = openRuleId();
    return typeof id === 'number' ? id : null;
  },
  (id): Promise<RuleRun[]> => core.ruleRuns(id, RUN_PAGE_SIZE),
  { initialValue: [] },
));

const refetchAll = (): void => {
  void refetchRules();
  if (typeof openRuleId() === 'number') void refetchRuns();
};
onAppEvent('rules-changed', refetchAll);
onAppEvent('privacy-changed', refetchAll);

/** Edits typed into a new rule's draft while it was added, by the added rule's id, for its editor to open with. */
const addedEdits = new Map<number, RuleInput>();

/**
 * Adds a rule and opens it, remounting the editor on it; throws with a message for the editor. `edited` is the draft
 * edited since `input` was sent, or null: the new rule's editor opens with it, still unsaved.
 */
export async function createRule(input: RuleInput, edited: () => RuleInput | null): Promise<void> {
  const id = await core.createRule(input);
  await refetchRules();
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
  await refetchRules();
}

export async function deleteRule(id: number): Promise<void> {
  await core.deleteRule(id);
  if (openRuleId() === id) setOpenPage(null);
  await refetchRules();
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
  await refetchRules();
  setOpenPage(id);
}

/** Lists `ids` under the named group; null = ungrouped. */
export async function setRuleGroup(ids: number[], group: string | null): Promise<void> {
  await core.setRuleGroup(ids, group);
  await refetchRules();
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

/** Shows a rule's editor in Settings → Rules. */
export function openRule(id: number): void {
  void setOpenRuleId(id).then((opened) => opened && openSettingsAt(RULES_SECTION));
}

/** Shows the new-rule starting points in Settings → Rules. */
export function startNewRule(): void {
  void setOpenRuleId('new').then((opened) => opened && openSettingsAt(RULES_SECTION));
}

/** Opens a new rule's editor, starting from `draft` (a starting point's). */
export function editNewRule(draft: RuleInput = newRuleInput()): void {
  setNewRuleDraft(draft); // before the page opens: the editor starts from it
  void setOpenRuleId('draft');
}

/** Previews recent keyword matches in a rule's Where. */
export const patternPreview = (pattern: string | TextMatch, where: RulePlaces, contains: ContentKind[] | null): Promise<PatternPreview> =>
  core.patternPreview(pattern, where, contains);
