// A declaring plugin's changes to the owner's rules: checked, applied only while the rule is as checked, undone exactly.
import { isObj } from '@shared/normalize';
import { PluginInactiveError } from '@shared/pluginCall';
import { actsAsYou, type Rule, type RuleInput } from '@shared/rules';
import { validateRuleInput } from '@shared/ruleSpec';
import { ruleKind, ruleKinds, type RuleSection } from '@shared/ruleKinds';
import { sameRuleInput, type AppliedRuleChange, type CheckedRuleChange, type RuleChange, type RuleKindInfo } from '@shared/ruleEdits';
import type { PluginDescriptor } from '@shared/bundledTypes';
import type { RuleKinds } from '../rules/kinds';

/** ctx.rules.edits, for a plugin whose descriptor sets `editsRules`. */
export interface RuleEdits {
  /** Every declared kind, in editor order, with its default config. */
  kinds(): RuleKindInfo[];
  /** Every rule as Settings → Rules lists it. */
  list(): Rule[];
  /** Validates a change without writing; throws the Rules editor's message. */
  check(change: RuleChange): CheckedRuleChange;
  /** Writes a checked change; throws when the rule changed since it was checked. */
  apply(change: CheckedRuleChange): AppliedRuleChange;
  /** Restores the rule as it was before an applied change; throws when the rule changed since. */
  undo(change: AppliedRuleChange): void;
}

const SECTIONS: readonly RuleSection[] = ['triggers', 'match', 'filters', 'actions'];
const OPS: readonly RuleChange['op'][] = ['create', 'update', 'turnOff'];
const CHANGED = 'This rule changed since. Review it again.';
const MANAGED = 'ChattyPop manages this rule; change it in Settings → Rules.';
const UNREADABLE = 'The rule could not be read.';

const inputOf = (r: Rule): RuleInput => ({ name: r.name, enabled: r.enabled, discordSend: r.discordSend, spec: r.spec });
const turnedOff = (r: RuleInput): RuleInput => ({ ...r, enabled: false });
const part = (p: unknown): boolean => isObj(p) && typeof p['type'] === 'string' && 'config' in p;
const parts = (list: unknown): boolean => Array.isArray(list) && list.every(part);

/** Structure first, so a malformed input from a model fails with the editor's message, not a TypeError. */
function checkedInput(raw: RuleInput): RuleInput {
  const r = raw as unknown as Record<string, unknown>;
  const spec = r['spec'];
  if (!isObj(r) || typeof r['name'] !== 'string' || typeof r['enabled'] !== 'boolean' || typeof r['discordSend'] !== 'boolean'
    || !isObj(spec) || !part(spec['trigger']) || !isObj(spec['gates']) || !parts(spec['match']) || !parts(spec['narrow']) || !parts(spec['actions'])) throw new Error(UNREADABLE);
  const input = structuredClone(raw);
  const sections: [RuleSection, readonly { type: string }[]][] = [['triggers', [input.spec.trigger]], ['match', input.spec.match], ['filters', input.spec.narrow], ['actions', input.spec.actions]];
  // A kind this build doesn't declare can't be checked, so a new edit may not use one.
  for (const [section, list] of sections) for (const p of list) if (!ruleKind(section, p.type)) throw new Error(`No rule ${section} kind ${p.type}.`);
  const ids = input.spec.actions.map((a) => a.id);
  if (ids.some((id) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw new Error('Each action needs its own id.');
  input.name = input.name.trim();
  validateRuleInput(input);
  return input;
}

const checked = (op: RuleChange['op'], ruleId: number | null, before: RuleInput | null, after: RuleInput): CheckedRuleChange =>
  ({ op, ruleId, before, after, actsAsYou: after.discordSend && after.spec.actions.some(actsAsYou) });

/** Builds the service; calls throw when undeclared or once the activation ends. */
export function ruleEdits(plugin: PluginDescriptor, kinds: RuleKinds, live: () => boolean): RuleEdits {
  const id = plugin.manifest.id;
  const ready = (): void => {
    if (!plugin.editsRules) throw new Error(`${id} edits rules but declares no editsRules`);
    if (!live()) throw new PluginInactiveError(id);
  };
  const writes = () => {
    ready();
    return kinds.writes();
  };
  const knownOp = (change: { op: unknown }): void => {
    if (!OPS.includes(change.op as RuleChange['op'])) throw new Error(UNREADABLE);
  };
  /** The owner's rule, which a plugin may change: it exists and ChattyPop doesn't manage it. */
  const owned = (ruleId: number): Rule => {
    const rule = writes().list().find((r) => r.id === ruleId);
    if (!rule) throw new Error('That rule no longer exists.');
    if (rule.builtin !== null) throw new Error(MANAGED);
    return rule;
  };
  const unchanged = (ruleId: number, expected: RuleInput | null): Rule => {
    const rule = owned(ruleId);
    if (!expected || !sameRuleInput(inputOf(rule), expected)) throw new Error(CHANGED);
    return rule;
  };
  return {
    kinds: () => {
      ready();
      return SECTIONS.flatMap((section) => ruleKinds(section).map((k): RuleKindInfo => ({
        section, type: k.type, label: k.label, hint: k.hint, defaultConfig: k.create(), unavailable: kinds.unavailable(section, k.type),
        ...('event' in k ? { event: k.event } : {}),
        ...('asksJev' in k ? { asksJev: k.asksJev } : {}),
        ...('targets' in k ? { targets: k.targets, actsAsYou: k.actsAsYou, liveOnly: k.liveOnly } : {}),
      })));
    },
    list: () => writes().list(),
    check: (change) => {
      knownOp(change);
      if (change.op === 'create') return checked('create', null, null, checkedInput(change.input));
      const before = inputOf(owned(change.ruleId));
      if (change.op === 'update') return checked('update', change.ruleId, before, checkedInput(change.input));
      if (!before.enabled) throw new Error('That rule is already off.');
      return checked('turnOff', change.ruleId, before, turnedOff(before));
    },
    apply: (change) => {
      knownOp(change);
      if (change.op === 'create') {
        if (change.ruleId !== null || change.before !== null) throw new Error(UNREADABLE);
        const after = checkedInput(change.after);
        return { ...checked('create', null, null, after), ruleId: writes().create(after) };
      }
      if (change.ruleId === null) throw new Error(UNREADABLE);
      const rule = unchanged(change.ruleId, change.before);
      // Turning off rewrites only the switch, so a rule using a kind this build lacks can still be turned off.
      const after = change.op === 'turnOff' ? turnedOff(inputOf(rule)) : checkedInput(change.after);
      writes().update(change.ruleId, after);
      return { ...checked(change.op, change.ruleId, inputOf(rule), after), ruleId: change.ruleId };
    },
    undo: (change) => {
      knownOp(change);
      unchanged(change.ruleId, change.after);
      if (change.op === 'create') writes().remove(change.ruleId);
      else if (change.before) writes().update(change.ruleId, change.before);
      else throw new Error(UNREADABLE);
    },
  };
}
