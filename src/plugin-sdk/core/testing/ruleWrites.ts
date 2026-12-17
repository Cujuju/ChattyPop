// The testing host's rule edits: stored and announced as RuleService does, with no rule engine, so rules never fire.
import type { AppEvent } from '@shared/contract';
import type { Db } from '@core/db';
import type { RuleKinds, RuleWrites } from '@core/rules/kinds';
import { deleteRule, insertRule, listRules, storedSpec, updateRule } from '@core/rules/ruleStore';

export function storedRuleWrites(db: Db, kinds: RuleKinds, emit: (e: AppEvent) => void, now: () => number): RuleWrites {
  const edited = (ruleId: number, matchChanged: boolean, deleted = false): void => {
    kinds.edited({ ruleId, matchChanged, deleted, spec: deleted ? null : storedSpec(db, ruleId) });
    emit({ type: 'rules-changed' });
  };
  return {
    list: () => listRules(db),
    create: (input) => {
      const id = insertRule(db, input, now());
      edited(id, false);
      return id;
    },
    update: (id, input) => edited(id, updateRule(db, id, input, now()).matchChanged),
    remove: (id) => {
      deleteRule(db, id);
      edited(id, false, true);
    },
  };
}
