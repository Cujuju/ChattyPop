import { describe, it, expect } from 'vitest';
import { block, workshop, type TextMatch, type Workshop } from '@cujuju/solidjs-pattern-workshop/engine';
import { ruleSubject } from '@shared/rules';
import { previewPattern } from '../src/core/patternPreview';
import { snippet } from '../src/core/queries/snippet';
import { rerunSubjects } from '../src/core/jev/rerun';
import { QUERY } from '../src/core/jev/questions';
import { probeRule, ruleHarness } from './ruleHarness';
import { settleAsync } from './helpers';

const config = (s: Workshop) => ({ workshop: s, spec: null, pattern: 'stale' });

// Fixed pre-toolkit data. Rebuilding these with the current editor would conceal changes to the saved format.
const guided: Workshop = {
  parts: [
    { text: 'please tell', kind: 'fixed', gap: '', words: ['please tell'] },
    { text: 'me', kind: 'list', gap: ' ', words: ['me', 'us'] },
    { text: 'more', kind: 'fixed', gap: ' ', words: ['more'] },
  ],
  scope: 'any', whole: false, require: '', exclude: '', other: '', combine: 'all', flags: 'iu',
  template: '', filter: 'off', field: '', amount: 150, days: 7, term: 'restock', distance: 1, intent: 'Restock news',
};

const savedRules: [string, TextMatch, string, string][] = [
  ['guided', config(guided), 'please tell us more', 'please tell them more'],
  ['manual', config({ ...guided, manual: { body: '^Hello$', flags: '' } }), 'Hello', 'hello'],
  ['keywords', { pattern: 'C++, restock', spec: null }, 'Restock!', 'restocked'],
  ['raw regex', { pattern: '/^Hello$/', spec: null }, 'hello', 'hello there'],
  ['word lists', {
    pattern: 'stale',
    spec: { anyOf: ['gb'], allOf: ['key*'], noneOf: ['closed'], wholeWords: true, matchCase: false },
  }, 'keyboard GB', 'keyboard GB closed'],
];

describe('pattern workshop', () => {
  it.each(savedRules)('reads saved %s rules unchanged for live runs and preview', (_, text, hit, miss) => {
    const h = ruleHarness();
    const id = h.rules.create(probeRule({ text }));
    const saved = h.rules.list().find((r) => r.id === id)!.spec.match[0]!.config as TextMatch;
    expect(saved).toEqual(text);
    const message = h.say(hit);
    h.say(miss);
    expect(h.probe.runs.map((r) => r.event)).toMatchObject([{ m: { id: message.id } }]);
    expect(previewPattern(h.db, saved, {}, null).hits.map((h) => h.messageId)).toEqual([message.id]);
  });

  it('persists the spec and agrees on archive, action and alert text', async () => {
    const h = ruleHarness();
    const text = config({
      ...guided,
      parts: [
        { ...block('Orbit 65'), cap: 'product' },
        block('restock', 'fixed', ' '),
        { ...block('$129.99', 'price', ' '), cap: 'price' },
        { ...block('keys.shop', 'domain', ' '), cap: 'website' },
      ],
      filter: 'below',
      field: 'price',
      template: '{product} is back at {price}. Shop at {website}.',
    });
    const id = h.rules.create(probeRule({ text }));
    const saved = h.rules.list().find((r) => r.id === id)!.spec.match[0]!.config;
    expect(saved).toEqual(text);
    h.say('Orbit 65 restock $180 keys.shop');
    h.say('Orbit 65 restock $99 keys.shop');
    await settleAsync();
    expect(previewPattern(h.db, text, {}, null).matched).toBe(1);
    expect(h.probe.runs).toHaveLength(1);
    const event = h.probe.runs[0]!.event;
    if (event.kind !== 'message') throw Error('Expected a message');
    expect(event.hit.highlight?.test(event.m.content)).toBe(true);
    expect(snippet(event.m.content, event.hit.highlight)).toBe('Orbit 65 is back at $99. Shop at keys.shop.');
  });

  it('only asks enabled Jev about local matches, and waits for an answer', async () => {
    const h = ruleHarness();
    const s = workshop([block('Orbit')]);
    s.filter = 'meaning';
    const text = config(s);
    expect(() => h.rules.create(probeRule({ text, meaning: 'Another question' }))).toThrow(/at most one/);
    const id = h.rules.create(probeRule({ text }));
    expect(rerunSubjects(h.db, QUERY.meaning)).toContain(ruleSubject(id));
    h.say('Orbit sale');
    expect(h.probe.runs).toHaveLength(0);
    expect(previewPattern(h.db, text, {}, null).matched).toBe(1);
    expect(h.jev.requests).toHaveLength(0);
    h.jev.on.topicMeaning = true;
    h.jev.values[ruleSubject(id)] = 1;
    h.say('Something else');
    h.say('Orbit restock');
    await settleAsync();
    expect(h.jev.requests).toHaveLength(1);
    expect(h.probe.runs).toHaveLength(1);
  });
});
