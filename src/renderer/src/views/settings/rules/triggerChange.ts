import { asksJev, ruleKind } from '@shared/ruleKinds';
import { MESSAGE_TRIGGER } from '@shared/ruleKinds/host';
import type { RuleSpec, RuleTrigger } from '@shared/rules';

/** Derive the confirmation from the same changes the editor will apply. Actions stay editable even when incompatible. */
export function triggerChange(spec: RuleSpec, trigger: RuleTrigger) {
  const windowed = ruleKind('triggers', trigger.type)?.event === 'window';
  const message = trigger.type === MESSAGE_TRIGGER;
  const gates = { ...spec.gates };
  const removed: string[] = [];
  const match = windowed ? [] : spec.match.filter((part) => message || !asksJev(part));
  if (match.length < spec.match.length) removed.push(windowed ? 'matches' : 'Jev conditions');
  if (!message && gates.edits) {
    removed.push('edited messages');
    gates.edits = false;
  }
  const patch: Partial<RuleSpec> = { trigger, match, gates };
  if (windowed) {
    if (spec.narrow.length) removed.push('filters');
    if (gates.authorIds?.length) removed.push('people');
    if (gates.missed) removed.push('missed messages');
    if (spec.limit) removed.push('run limit');
    patch.narrow = [];
    patch.limit = undefined;
    gates.authorIds = undefined;
    gates.authorsNot = undefined;
    gates.missed = false;
  }
  return { patch, removed, windowed };
}
