// A rule's run limit: events past it are recorded, not run, and don't count toward it.
import { describe, expect, it } from 'vitest';
import { limitSkipped, RULE_LIMIT_RUNS_MAX, ruleLimitText } from '@shared/ruleLimit';
import { validateRuleSpec } from '@shared/ruleSpec';
import { MS_PER_HOUR, MS_PER_MIN } from '@shared/units';
import { settleAsync } from './helpers';
import { probeAction, ruleHarness, ruleInput, runsOf } from './ruleHarness';

const TWO_A_MINUTE = { runs: 2, perMs: MS_PER_MIN };

describe('rule limit', () => {
  it('runs at most the limit per span; later events are recorded as skipped, and the span slides', async () => {
    // Behind real time, so the harness's real-time messages are newer than the rule.
    let t = Date.now() - MS_PER_MIN;
    const h = ruleHarness(() => t);
    const input = ruleInput([probeAction()]);
    const id = h.rules.create({ ...input, spec: { ...input.spec, limit: TWO_A_MINUTE } });
    for (const text of ['a', 'b', 'c', 'd']) h.say(text);
    await settleAsync();
    expect(runsOf(h, id).map(([, , outcomes]) => outcomes)).toEqual([['done'], ['done'], ['skipped'], ['skipped']]);
    expect(h.rules.runs(id, 1)[0]!.actions[0]!.detail).toBe(limitSkipped(TWO_A_MINUTE));
    expect(ruleLimitText({ runs: 1, perMs: MS_PER_HOUR })).toBe('once an hour');
    expect(h.probe.runs).toHaveLength(2);
    // Limited runs count neither toward the limit nor as fired.
    expect(h.rules.list().find((r) => r.id === id)!.fired).toBe(2);

    t += MS_PER_MIN;
    h.say('e');
    await settleAsync();
    expect(runsOf(h, id).at(-1)![2]).toEqual(['done']);
  });

  it('no limit: every event runs', async () => {
    const h = ruleHarness();
    const id = h.rules.create(ruleInput([probeAction()]));
    for (const text of ['a', 'b', 'c']) h.say(text);
    await settleAsync();
    expect(runsOf(h, id).map(([, , outcomes]) => outcomes)).toEqual([['done'], ['done'], ['done']]);
  });

  it('accepts whole runs within bounds over a listed span, and no limit on a scheduled rule', () => {
    const spec = ruleInput([probeAction()]).spec;
    expect(() => validateRuleSpec({ ...spec, limit: TWO_A_MINUTE }, false)).not.toThrow();
    for (const limit of [
      { runs: 0, perMs: MS_PER_MIN },
      { runs: 1.5, perMs: MS_PER_MIN },
      { runs: RULE_LIMIT_RUNS_MAX + 1, perMs: MS_PER_MIN },
      { runs: 2, perMs: 2 * MS_PER_HOUR },
    ])
      expect(() => validateRuleSpec({ ...spec, limit }, false)).toThrow();
    const timed = ruleInput([probeAction()], { trigger: { kind: 'daily', at: '09:00', days: [0, 1, 2, 3, 4, 5, 6] } }).spec;
    expect(() => validateRuleSpec({ ...timed, limit: TWO_A_MINUTE }, false)).toThrow(/clear its limit/);
  });
});
