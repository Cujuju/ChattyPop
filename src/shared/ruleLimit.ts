// A rule's run limit: at most so many events per minute, hour or day.
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MIN } from './units';

/** At most `runs` events per `perMs`; events past it are claimed and recorded, their actions not run. */
export interface RuleLimit {
  runs: number;
  perMs: number;
}

/** The spans a limit counts over: the unit's name and "per" wording. */
export const RULE_LIMIT_SPANS: Readonly<Record<number, { unit: string; per: string }>> = {
  [MS_PER_MIN]: { unit: 'minute', per: 'a minute' },
  [MS_PER_HOUR]: { unit: 'hour', per: 'an hour' },
  [MS_PER_DAY]: { unit: 'day', per: 'a day' },
};

/** What turning the limit on offers first: the owner's example for AI answer rules. */
export const NEW_RULE_LIMIT: RuleLimit = { runs: 2, perMs: MS_PER_MIN };
/** Most runs a limit may allow; a higher one would no longer bound anything, so "no limit" says it plainly. */
export const RULE_LIMIT_RUNS_MAX = 1000;

/** "2 times an hour". `l` is validated, so its span is listed. */
export const ruleLimitText = (l: RuleLimit): string =>
  `${l.runs === 1 ? 'once' : `${l.runs} times`} ${RULE_LIMIT_SPANS[l.perMs]!.per}`;

/** Recorded on each action of an event past the limit. */
export const limitSkipped = (l: RuleLimit): string =>
  `Not run: this rule runs at most ${ruleLimitText(l)}, and that many ran in the last ${RULE_LIMIT_SPANS[l.perMs]!.unit}.`;

/** Throws a message for the editor. */
export function validateRuleLimit(l: RuleLimit): void {
  if (!Number.isInteger(l.runs) || l.runs < 1 || l.runs > RULE_LIMIT_RUNS_MAX)
    throw new Error(`Limit the rule to a whole number of runs from 1 to ${RULE_LIMIT_RUNS_MAX}.`);
  if (!Object.hasOwn(RULE_LIMIT_SPANS, l.perMs)) throw new Error('Pick a minute, an hour or a day for the limit.');
}
