// A plugin's changes to the owner's rules (ctx.rules.edits): checked against the rule as it was, applied, and undone exactly.
import type { RuleInput } from './rules';
import type { RuleSection } from './ruleKinds/types';

/** A proposed change. Turning a rule off stands in for deleting it, so its history survives and undo is exact. */
export type RuleChange =
  | { op: 'create'; input: RuleInput }
  | { op: 'update'; ruleId: number; input: RuleInput }
  | { op: 'turnOff'; ruleId: number };

/** A change validated against the rule as it was; apply refuses it once the stored rule differs from `before`. */
export interface CheckedRuleChange {
  op: RuleChange['op'];
  /** null for a create until it is applied. */
  ruleId: number | null;
  /** The stored rule when checked; null for a create. */
  before: RuleInput | null;
  /** The rule as it will be stored. */
  after: RuleInput;
  /** `after` posts or reacts on Discord as the owner: its Discord opt-in is on and an action acts as them. */
  actsAsYou: boolean;
}

/** An applied change; undo refuses it once the stored rule differs from `after`. */
export interface AppliedRuleChange extends CheckedRuleChange {
  ruleId: number;
}

/** A declared rule kind, for a plugin that writes rules: its config shape is `defaultConfig`'s. */
export interface RuleKindInfo {
  section: RuleSection;
  type: string;
  label: string;
  hint: string;
  /** A fresh part's config (the kind's `create()`). */
  defaultConfig: unknown;
  /** Why it can't run now (its plugin is off or failed); null while it can. */
  unavailable: string | null;
  /** Triggers: whether it supplies a message or a time window. */
  event?: 'message' | 'window';
  /** Matches: whether it asks Jev. */
  asksJev?: boolean;
  /** Actions: what it acts on, whether it needs the Discord opt-in, and whether it skips missed messages. */
  targets?: readonly ('message' | 'window')[];
  actsAsYou?: boolean;
  liveOnly?: boolean;
}

/** JSON with object keys sorted, so equal values compare equal however their keys were ordered. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Whether two rules store the same name, switch, Discord opt-in and spec. */
export const sameRuleInput = (a: RuleInput, b: RuleInput): boolean =>
  canonical([a.name, a.enabled, a.discordSend, a.spec]) === canonical([b.name, b.enabled, b.discordSend, b.spec]);
