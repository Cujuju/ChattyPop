// Rule JSON: reading a stored spec with version upgrades, checking edits and creating actions with defaults.
import { orList } from './lists';
import { newGates } from './ruleGates';
export { newGates } from './ruleGates';
import { MESSAGE_TRIGGER } from './ruleKinds/host';
import { SNOWFLAKE_ID } from './discord';
import { asksJev, ruleKind, ruleKinds, type RuleKindLookup, type RuleSection, type RuleSections } from './ruleKinds';
import { BUNDLED_PLUGINS } from './bundledPlugins';
import { localManagedKey } from './bundledTypes';
import {
  RULE_SPEC_VERSION,
  type RuleAction,
  type RuleGates,
  type RuleInput,
  type RulePart,
  type RuleSpec,
} from './rules';
import { upgradeRuleSpec } from './ruleUpgrade';
import { validateRuleLimit } from './ruleLimit';

export { upgradeV3, upgradeRuleSpec } from './ruleUpgrade';

/** Upgrades and validates stored structure, preserving unavailable plugin configurations for editing. */
export function parseRuleSpec(json: string, builtin: string | null = null): RuleSpec {
  const spec = upgradeRuleSpec(json, builtin);
  validateRuleSpec(spec, true, builtin);
  return spec;
}

/** Checks the rule name, its parts and its permission to act as the owner; kindOf resolves kinds (default: this build's). */
export function validateRuleInput(input: RuleInput, builtin: string | null = null, kindOf: RuleKindLookup = ruleKind): void {
  if (!input.name.trim()) throw new Error('Name the rule.');
  validateRuleSpec(input.spec, input.discordSend, builtin, kindOf);
}
/**
 * Checks a part against its kind. A plugin part this build lacks is kept unchecked, so the rule still loads and saves;
 * ruleUnavailable says why it can't run.
 */
function validatePart<S extends RuleSection>(section: S, p: RulePart, kindOf: RuleKindLookup) {
  const k = kindOf(section, p.type);
  if (!k) {
    if (!/^[^.]+\.[^.]+/.test(p.type)) throw new Error('The rule could not be read.');
    return null;
  }
  k.validate(p.config);
  return k;
}

/** Validates what decides a message: trigger, gates, matches and filters; throws a message for the editor. */
export function validateRuleConditions(spec: RuleSpec, kindOf: RuleKindLookup = ruleKind): RuleSections['triggers'] | null {
  if (spec.v !== RULE_SPEC_VERSION) throw new Error('The rule could not be read.');
  const trigger = validatePart('triggers', spec.trigger, kindOf);
  const g = spec.gates;
  if (typeof g.edits !== 'boolean' || typeof g.missed !== 'boolean') throw new Error('The rule could not be read.');
  if (g.authorIds?.some((id) => !SNOWFLAKE_ID.test(id))) throw new Error('Pick each person again.');
  if (spec.matchAll !== undefined && typeof spec.matchAll !== 'boolean') throw new Error('The rule could not be read.');
  for (const p of spec.match) validatePart('match', p, kindOf);
  // A filter's own config holds its alternatives, so a repeated filter kind would only split them.
  if (new Set(spec.narrow.map((p) => p.type)).size !== spec.narrow.length)
    throw new Error('A filter may appear only once.');
  for (const p of spec.narrow) validatePart('filters', p, kindOf);
  const asked = spec.match.filter((p) => asksJev(p, kindOf));
  if (asked.length > 1) throw new Error('Pick at most one match that asks Jev.');
  if (asked.length && spec.trigger.type !== MESSAGE_TRIGGER)
    throw new Error('Matching by meaning or a Jev question works only when the rule starts on new messages.');
  return trigger;
}

/** Validates parts and cross-part constraints; throws a message for the editor. */
export function validateRuleSpec(
  spec: RuleSpec,
  discordSend: boolean,
  builtin: string | null = null,
  kindOf: RuleKindLookup = ruleKind,
): void {
  const trigger = validateRuleConditions(spec, kindOf);
  const g = spec.gates;
  // Scheduled windows cover time and channels, not individual message matches or authors.
  if (trigger?.event === 'window') {
    if (spec.match.length || spec.narrow.length)
      throw new Error(
        'A rule that runs on a schedule acts on a stretch of time, not on messages: clear what it matches.',
      );
    if (g.authorIds?.length) throw new Error('A rule that runs on a schedule covers everyone: clear who it is for.');
    if (spec.limit) throw new Error('A rule that runs on a schedule keeps its own timing: clear its limit.');
  }
  if (spec.limit) validateRuleLimit(spec.limit);
  if (builtin) {
    for (const plugin of BUNDLED_PLUGINS) {
      const key = localManagedKey(plugin.manifest.id, builtin) ?? plugin.adopts?.managedRules?.[builtin];
      if (key) plugin.managedRules?.[key]?.(spec);
    }
  }
  if (!spec.actions.length) throw new Error('Add at least one action.');
  if (new Set(spec.actions.map((a) => a.id)).size !== spec.actions.length)
    throw new Error('The rule could not be read.');
  for (const a of spec.actions) {
    const k = validatePart('actions', a, kindOf);
    if (!k) continue;
    if (trigger && !k.targets.includes(trigger.event))
      throw new Error(
        trigger.event === 'window'
          ? `A rule that runs on a schedule can only ${windowActionsText()}.`
          : 'This action cannot act on a message.',
      );
    if (k.actsAsYou && !discordSend) throw new Error('Turn on "Post to Discord as you" to let this rule post.');
  }
}

/** What a scheduled rule may do, from the actions that act on windows, e.g. "summarize or run a plugin command". */
function windowActionsText(): string {
  const verbs = ruleKinds('actions')
    .filter((k) => k.targets.includes('window'))
    .map((k) => k.label.charAt(0).toLowerCase() + k.label.slice(1));
  return orList(verbs);
}

/** A new host or bundled plugin action with its declared defaults. */
export function newRuleAction(type: string, id: string = crypto.randomUUID()): RuleAction {
  const k = ruleKind('actions', type);
  if (!k) throw new Error(`No rule action ${type} in this ChattyPop.`);
  return { id, type, config: k.create() };
}

/** A new rule: every new message, alerting. */
export const newRuleInput = (): RuleInput => ({
  name: '',
  enabled: true,
  discordSend: false,
  spec: {
    v: RULE_SPEC_VERSION,
    trigger: { type: MESSAGE_TRIGGER, config: null },
    gates: newGates(),
    match: [],
    narrow: [],
    actions: ruleKinds('actions').filter((kind) => kind.defaultForNewRule).slice(0, 1).map((kind) => newRuleAction(kind.type)),
  },
});
