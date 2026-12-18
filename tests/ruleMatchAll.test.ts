// Matches may repeat a kind; any one suffices, or with matchAll every one must hold, Jev's question included.
import { beforeEach, describe, expect, it } from 'vitest';
import { ruleSubject, type RulePart } from '@shared/rules';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { settleAsync } from './helpers';
import { probeRule, ruleHarness, runsOf, type Harness } from './ruleHarness';

let h: Harness;
beforeEach(() => {
  h = ruleHarness();
  h.jev.on.ruleQuestions = true;
});

const text = (pattern: string): RulePart => ({ type: 'text', config: { pattern, spec: null } });
const ASK: CustomJevQuestion = { type: 'noul', question: 'Is it about keyboards?', yes: '', no: '', minProbability: 0.5 };
const create = (match: RulePart[], matchAll: boolean): number => {
  const input = probeRule({});
  return h.rules.create({ ...input, spec: { ...input.spec, match, matchAll } });
};
const fired = (id: number): string[] => runsOf(h, id).map(([messageId]) => messageId ?? '');

describe('rule match any or all', () => {
  it('any: one of two keyword matches of the same kind suffices', () => {
    const id = create([text('alpha'), text('beta')], false);
    const a = h.say('alpha here');
    const b = h.say('beta here');
    h.say('gamma here');
    expect(fired(id)).toEqual([a.id, b.id]);
  });

  it('all: every keyword match must hold', () => {
    const id = create([text('alpha'), text('beta')], true);
    h.say('alpha here');
    h.say('beta here');
    const both = h.say('beta then alpha');
    expect(fired(id)).toEqual([both.id]);
  });

  it('all: asks Jev only once the direct matches hold, and fires only on yes', async () => {
    const id = create([text('keycap'), { type: 'jev', config: ASK }], true);
    h.jev.values = { [ruleSubject(id)]: 0.9 };
    h.say('lunch?');
    await settleAsync();
    expect(h.jev.requests.flatMap((r) => Object.keys(r.questions))).toEqual([]);
    const yes = h.say('new keycap set');
    await settleAsync();
    h.jev.values = { [ruleSubject(id)]: 0.1 };
    h.say('old keycap set');
    await settleAsync();
    expect(fired(id)).toEqual([yes.id]);
  });

  it('any: a keyword hit fires without Jev; a miss asks Jev', async () => {
    const id = create([text('keycap'), { type: 'jev', config: ASK }], false);
    h.jev.values = { [ruleSubject(id)]: 0.9 };
    const direct = h.say('new keycap set');
    await settleAsync();
    expect(h.jev.requests).toEqual([]);
    const asked = h.say('switches and boards');
    await settleAsync();
    expect(fired(id)).toEqual([direct.id, asked.id]);
  });
});
