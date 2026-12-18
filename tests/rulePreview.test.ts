// The rule editor's Test it: the draft's matches (any or all), required filters and scope decide, as the engine decides.
import { beforeEach, describe, expect, it } from 'vitest';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import type { RulePart, RuleSpec } from '@shared/rules';
import { trySample } from '../src/renderer/src/views/settings/rules/ruleSample';
import { probeRule, ruleHarness, type Harness } from './ruleHarness';

let h: Harness;
beforeEach(() => {
  h = ruleHarness();
});

const text = (pattern: string): RulePart => ({ type: 'text', config: { pattern, spec: null } });
const ASK: CustomJevQuestion = { type: 'noul', question: 'Is it about keyboards?', yes: '', no: '', minProbability: 0.5 };
const draft = (match: RulePart[], o: { matchAll?: boolean; narrow?: RulePart[] } = {}): RuleSpec => {
  const { spec } = probeRule({});
  return { ...spec, match, matchAll: o.matchAll, narrow: o.narrow ?? [] };
};
const image = (content: string) =>
  h.say(content, { extra: { attachments: [{ id: `i-${content}`, filename: 'f', content_type: 'image/png', url: 'https://cdn.example/f' }] } });
const ids = (spec: RuleSpec) => h.rules.preview(spec).hits.map((x) => x.messageId).sort();

describe('the archive check of a whole draft rule', () => {
  it('any: either text match suffices; all: both must hold', () => {
    const a = h.say('alpha here');
    const b = h.say('beta here');
    const both = h.say('beta then alpha');
    h.say('gamma here');
    expect(ids(draft([text('alpha'), text('beta')]))).toEqual([a.id, b.id, both.id].sort());
    expect(ids(draft([text('alpha'), text('beta')], { matchAll: true }))).toEqual([both.id]);
  });

  it('applies the required filters to every match', () => {
    const pictured = image('alpha with a picture');
    h.say('alpha without one');
    expect(ids(draft([text('alpha'), text('beta')], { narrow: [{ type: 'contains', config: ['image'] }] }))).toEqual([pictured.id]);
  });

  it("marks every match's words in the snippet", () => {
    h.say('beta then alpha');
    const [hit] = h.rules.preview(draft([text('alpha'), text('beta')], { matchAll: true })).hits;
    expect(hit!.marks.map(([s, e]) => hit!.text.slice(s, e))).toEqual(['beta', 'alpha']);
  });

  it('counts the messages Jev would be asked about apart, once the other matches hold', () => {
    h.say('lunch?');
    const keycap = h.say('new keycap set');
    const preview = h.rules.preview(draft([text('keycap'), { type: 'jev', config: ASK }], { matchAll: true }));
    expect([preview.matched, preview.asked]).toEqual([0, 1]);
    expect(preview.hits.map((x) => [x.messageId, x.jev])).toEqual([[keycap.id, true]]);
  });

  it('refuses a draft saving would refuse', () => {
    expect(() => h.rules.preview(draft([text('/(/')]))).toThrow();
    const twoQuestions = draft([{ type: 'jev', config: ASK }, { type: 'jev', config: ASK }]);
    expect(() => h.rules.preview(twoQuestions)).toThrow(/at most one match that asks Jev/);
  });
});

describe('a typed message tried against the draft', () => {
  it('combines the text matches any or all, and marks each hit', () => {
    const any = trySample(draft([text('alpha'), text('beta')]), 'beta only');
    expect(any.summary).toBe('Matches.');
    expect(any.marks).toEqual([[0, 4]]);
    expect(trySample(draft([text('alpha'), text('beta')], { matchAll: true }), 'beta only').summary).toBe('No match.');
  });

  it('points to the archive check for conditions a typed message cannot show', () => {
    const filtered = draft([text('alpha')], { narrow: [{ type: 'contains', config: ['image'] }] });
    expect(trySample(filtered, 'alpha').summary).toMatch(/Check the archive/);
    expect(trySample(draft([text('alpha'), { type: 'jev', config: ASK }]), 'gamma').summary).toMatch(/Check the archive/);
    expect(trySample(draft([{ type: 'jev', config: ASK }]), 'alpha').summary).toMatch(/Add a Message text match/);
  });
});
