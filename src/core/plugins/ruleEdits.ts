// A declaring plugin's changes to the owner's rules: checked, applied only while the rule is as checked, undone exactly.
import { isObj } from '@shared/normalize';
import { PluginInactiveError } from '@shared/pluginCall';
import { RULE_SPEC_VERSION, type Rule, type RuleGates, type RuleInput, type RuleSpec } from '@shared/rules';
import { upgradeRuleSpec, validateRuleInput } from '@shared/ruleSpec';
import type { RuleSection } from '@shared/ruleKinds';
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
/** Every spec and gate field; a misspelt one in a new edit would be ignored, e.g. a place list that never narrows. */
const SPEC_FIELDS: Record<keyof RuleSpec, true> = { v: true, trigger: true, gates: true, match: true, matchAll: true, narrow: true, actions: true, limit: true };
const GATE_FIELDS: Record<keyof RuleGates, true> = { guildIds: true, channelIds: true, authorIds: true, authorsNot: true, edits: true, missed: true };
const unknownField = (o: Record<string, unknown>, known: object): string | undefined => Object.keys(o).find((k) => !Object.hasOwn(known, k));
/**
 * A new edit's config must survive JSON (undefined would be dropped on save, so the stored rule would differ from the
 * checked one); a stored rule's part may already lack one.
 */
const part = (p: unknown, stored: boolean): boolean => isObj(p) && typeof p['type'] === 'string' && (stored || p['config'] !== undefined);
const parts = (list: unknown, stored: boolean): boolean => Array.isArray(list) && list.every((p) => part(p, stored));
const ids = (list: unknown): boolean => list === undefined || (Array.isArray(list) && list.every((id) => typeof id === 'string'));
/** A plugin built against an older SDK writes an older rule format; it is upgraded as a stored rule is. */
function currentFormat(raw: unknown): unknown {
  const spec = isObj(raw) ? raw['spec'] : undefined;
  if (!isObj(raw) || !isObj(spec) || typeof spec['v'] !== 'number' || spec['v'] >= RULE_SPEC_VERSION) return raw;
  try {
    return { ...raw, spec: upgradeRuleSpec(JSON.stringify(spec)) };
  } catch {
    throw new Error(UNREADABLE);
  }
}
/** Optional place and people lists must be string arrays: anything else would read as "everywhere" or "anyone". */
const gates = (g: unknown): boolean => isObj(g) && ids(g['guildIds']) && ids(g['channelIds']) && ids(g['authorIds'])
  && (g['authorsNot'] === undefined || typeof g['authorsNot'] === 'boolean');

/** Builds the service; every call throws when undeclared or once the activation ends. */
export function ruleEdits(plugin: PluginDescriptor, kinds: RuleKinds, live: () => boolean): RuleEdits {
  const id = plugin.manifest.id;
  const ready = (): void => {
    if (!plugin.editsRules) throw new Error(`${id} edits rules but declares no editsRules`);
    if (!live()) throw new PluginInactiveError(id);
  };
  const actsAsYou = (r: RuleInput): boolean => r.discordSend && r.spec.actions.some((a) => kinds.kindOf('actions', a.type)?.actsAsYou !== false);
  const checked = (op: RuleChange['op'], ruleId: number | null, before: RuleInput | null, after: RuleInput): CheckedRuleChange =>
    ({ op, ruleId, before, after, actsAsYou: actsAsYou(after) });
  /**
   * A rule as Settings → Rules would save it, checked against this host's kinds. Structure first, so input from a model
   * fails with a message, not a TypeError. `stored` admits a rule as the store may already hold it: with kinds this host
   * lacks and parts saved without a config.
   */
  const validInput = (raw: unknown, stored: boolean): RuleInput => {
    const spec = isObj(raw) ? raw['spec'] : undefined;
    if (!isObj(raw) || typeof raw['name'] !== 'string' || typeof raw['enabled'] !== 'boolean' || typeof raw['discordSend'] !== 'boolean'
      || !isObj(spec) || !part(spec['trigger'], stored) || !gates(spec['gates'])
      || !parts(spec['match'], stored) || !parts(spec['narrow'], stored) || !parts(spec['actions'], stored)) throw new Error(UNREADABLE);
    if (!stored) {
      const unknown = unknownField(spec, SPEC_FIELDS) ?? unknownField(spec['gates'] as Record<string, unknown>, GATE_FIELDS);
      if (unknown !== undefined) throw new Error(`${UNREADABLE} Unknown field ${unknown}.`);
    }
    const input = structuredClone(raw) as unknown as RuleInput;
    if (input.spec.actions.some((a) => typeof a.id !== 'string' || !a.id)) throw new Error('Each action needs its own id.');
    try {
      if (!stored) {
        const sections: [RuleSection, readonly { type: string }[]][] = [['triggers', [input.spec.trigger]], ['match', input.spec.match], ['filters', input.spec.narrow], ['actions', input.spec.actions]];
        for (const [section, list] of sections) {
          for (const p of list) if (!kinds.kindOf(section, p.type)) throw new Error(`No rule ${section} kind ${p.type}.`);
        }
      }
      validateRuleInput(input, null, kinds.kindOf);
    } catch (err) {
      // A config of the wrong shape trips a kind's validator; the editor's own messages pass through.
      if (err instanceof TypeError) throw new Error(`${UNREADABLE} ${err.message}`);
      throw err;
    }
    return input;
  };
  /** A new edit: trimmed, and only with kinds this host declares, since others can't be checked. */
  const checkedInput = (raw: unknown): RuleInput => {
    const input = validInput(currentFormat(raw), false);
    input.name = input.name.trim();
    return input;
  };
  const known = (change: unknown): CheckedRuleChange => {
    ready();
    if (!isObj(change) || !OPS.includes(change['op'] as RuleChange['op'])) throw new Error(UNREADABLE);
    return change as unknown as CheckedRuleChange;
  };
  const ruleIdOf = (change: { ruleId: unknown }): number => {
    if (typeof change.ruleId !== 'number') throw new Error(UNREADABLE);
    return change.ruleId;
  };
  /** The owner's rule, which a plugin may change: it exists and ChattyPop doesn't manage it. */
  const owned = (ruleId: number): Rule => {
    const rule = kinds.writes().list().find((r) => r.id === ruleId);
    if (!rule) throw new Error('That rule no longer exists.');
    if (rule.builtin !== null) throw new Error(MANAGED);
    return rule;
  };
  const unchanged = (ruleId: number, expected: unknown): Rule => {
    const rule = owned(ruleId);
    if (!isObj(expected) || !sameRuleInput(inputOf(rule), expected as unknown as RuleInput)) throw new Error(CHANGED);
    return rule;
  };
  return {
    kinds: () => {
      ready();
      return SECTIONS.flatMap((section) => kinds.ordered(section).map((k): RuleKindInfo => ({
        section, type: k.type, label: k.label, hint: k.hint, defaultConfig: k.create(), unavailable: kinds.unavailable(section, k.type),
        ...('event' in k ? { event: k.event } : {}),
        ...('asksJev' in k ? { asksJev: k.asksJev } : {}),
        ...('targets' in k ? { targets: k.targets, actsAsYou: k.actsAsYou, liveOnly: k.liveOnly } : {}),
      })));
    },
    list: () => {
      ready();
      return kinds.writes().list();
    },
    check: (raw) => {
      const change = known(raw) as unknown as RuleChange & { input?: unknown };
      if (change.op === 'create') return checked('create', null, null, checkedInput(change.input));
      const ruleId = ruleIdOf(change);
      const before = inputOf(owned(ruleId));
      if (change.op === 'update') return checked('update', ruleId, before, checkedInput(change.input));
      if (!before.enabled) throw new Error('That rule is already off.');
      return checked('turnOff', ruleId, before, turnedOff(before));
    },
    apply: (raw) => {
      const change = known(raw);
      if (change.op === 'create') {
        if (change.ruleId !== null || change.before !== null) throw new Error(UNREADABLE);
        const after = checkedInput(change.after);
        return { ...checked('create', null, null, after), ruleId: kinds.writes().create(after) };
      }
      const ruleId = ruleIdOf(change);
      const before = inputOf(unchanged(ruleId, change.before));
      // Turning off rewrites only the switch, so a rule using a kind this host lacks can still be turned off.
      if (change.op === 'turnOff' && (!isObj(change.after) || !sameRuleInput(change.after, turnedOff(before)))) throw new Error(UNREADABLE);
      const after = change.op === 'turnOff' ? turnedOff(before) : checkedInput(change.after);
      kinds.writes().update(ruleId, after);
      return { ...checked(change.op, ruleId, before, after), ruleId };
    },
    undo: (raw) => {
      const change = known(raw);
      const ruleId = ruleIdOf(change);
      unchanged(ruleId, change.after);
      // Only a create has no earlier rule; a record claiming otherwise is refused, not guessed at.
      if (change.op === 'create') {
        if (change.before !== null) throw new Error(UNREADABLE);
        kinds.writes().remove(ruleId);
      } else {
        const before = validInput(change.before, true);
        // A turn-off changed only the switch, so its earlier rule is the applied one switched back on.
        if (change.op === 'turnOff' && (!before.enabled || !sameRuleInput(turnedOff(before), change.after as RuleInput))) throw new Error(UNREADABLE);
        kinds.writes().update(ruleId, before);
      }
    },
  };
}
