import { describe, it, expect } from 'vitest';
import { block, guidedSource, textOf, workshop, workshopRegex, type Workshop } from '@shared/guidedPattern';
import { catalog, links, type Kind, type Link } from '@shared/patternCatalog';
import { prepareText } from '@shared/patternMatch';
import { ruleSubject } from '@shared/rules';
import { preset, templates } from '../src/renderer/src/views/settings/rules/workshop/examples';
import {
  detect,
  makeChoice,
  merge,
  reorder,
  replaceText,
  split,
  splitWords,
  ungroup,
} from '../src/renderer/src/views/settings/rules/workshop/editing';
import { previewPattern } from '../src/core/patternPreview';
import { snippet } from '../src/core/queries/snippet';
import { rerunSubjects } from '../src/core/jev/rerun';
import { QUERY } from '../src/core/jev/questions';
import { probeRule, ruleHarness } from './ruleHarness';
import { settleAsync } from './helpers';

const config = (s: Workshop) => ({ workshop: s, spec: null, pattern: 'stale' });
const matches = (s: Workshop, t: string) => !prepareText(config(s)).check(t).reason;

describe('pattern workshop', () => {
  it.each(templates.map((name, i) => [name, i] as const))('runs the %s examples through the saved matcher', (_, i) => {
    const { pattern, examples } = preset(i);
    for (const [text, yes] of examples) expect(matches(pattern, text), text).toBe(yes);
  });

  it('turns selected words into independent choices and keeps surrounding edits literal', () => {
    const text = 'please tell me more';
    const range = makeChoice([block(text)], 11, 14)!;
    expect(range.selected).toBe(1);
    range.parts[1]!.words.push('us');
    expect(guidedSource(workshop(range.parts))).toBe('please\\s+tell\\s+(?:me|us)\\s+more');
    const plus = replaceText(range.parts, text + ' for $2.00');
    const next = makeChoice(plus, 0, 11)!;
    next.parts[0]!.words.push('send');
    expect(matches(workshop(next.parts), 'send us more for $2.00')).toBe(true);
    expect(matches(workshop(next.parts), 'send them more for $2.00')).toBe(false);
    const detected = detect(plus);
    expect(detected.parts.at(-1)?.kind).toBe('price');
    expect(matches(workshop(detected.parts), 'please tell us more for $12.50')).toBe(true);
    expect(textOf(detected.parts)).toBe(text + ' for $2.00');
  });

  it('preserves grouped semantics, connections and reordering', () => {
    const { parts } = preset(0).pattern;
    const grouped = merge(parts, 0);
    expect(guidedSource(workshop(grouped))).toEqual(guidedSource(workshop(parts)));
    expect(ungroup(grouped, 0)).toEqual(parts);
    expect(textOf(reorder(parts, 1, 0))).toBe('me please tell more');
    expect(textOf(split(parts, 0, 6)!)).toBe(textOf(parts));
    expect(splitWords(parts).map((p) => p.kind)).toEqual(['fixed', 'fixed', 'list', 'fixed']);
  });

  it('compiles every catalog type and connection', () => {
    for (const kind of Object.keys(catalog) as Kind[]) {
      const before = { ...block('a'), cap: 'first' };
      const part = { ...block('x', kind, ' '), ref: 'first', inner: [block('x')] };
      expect(() => workshopRegex(workshop([before, part])), kind).not.toThrow();
    }
    for (const link of Object.keys(links) as Link[]) {
      const parts = [block('a'), { ...block('b', 'fixed', ' '), link }];
      expect(() => workshopRegex(workshop(parts)), link).not.toThrow();
    }
  });
  it('handles optional neighbors, either order, message scope and exclusions', () => {
    const s = preset(0).pattern;
    s.scope = 'full';
    s.parts[0]!.repeat = 'optional';
    s.parts[1]!.repeat = 'optional';
    expect(matches(s, 'more')).toBe(true);
    expect(matches(s, 'us more')).toBe(true);
    expect(matches(s, 'please tell more')).toBe(true);
    const near = preset(3).pattern;
    near.parts[1]!.link = 'either';
    near.exclude = 'sold out';
    near.require = 'now';
    expect(matches(near, 'restock Orbit now')).toBe(true);
    expect(matches(near, 'sold out Orbit restock now')).toBe(false);
    expect(matches(near, 'Orbit restock now sold out')).toBe(false);
    expect(matches(near, 'restock Orbit')).toBe(false);
  });

  it('rejects missing references and empty or invalid ranges', () => {
    const s = preset(4).pattern;
    delete s.parts[0]!.cap;
    expect(() => prepareText(config(s))).toThrow(/previously named/);
    expect(() => workshopRegex(workshop([{ ...block('test'), repeat: 'optional' }]))).toThrow(/required/);
    expect(() => workshopRegex(workshop([{ ...block('test'), repeat: 'many', from: 5, to: 2 }]))).toThrow(/whole number/);
    expect(() => workshopRegex(workshop([block('test', 'list', '', [])]))).toThrow(/word or phrase/);
  });

  it('keeps explicit no-flags manual regex case sensitive and supports numbered templates', () => {
    const s = workshop();
    s.manual = { body: '(Hello) (world)', flags: '' };
    s.template = '{2} · {1} · {match}';
    expect(matches(s, 'hello world')).toBe(false);
    expect(prepareText(config(s)).check('Hello world').alert).toBe('world · Hello · Hello world');
    s.template = '{missing}';
    expect(() => prepareText(config(s))).toThrow(/Unknown capture/);
  });

  it('checks fuzzy spelling only after the pattern matches', () => {
    const s = workshop([block('Orbit')]);
    s.filter = 'fuzzy';
    expect(matches(s, 'Orbit restok')).toBe(true);
    expect(matches(s, 'Orbit resting')).toBe(false);
    expect(matches(s, 'restock')).toBe(false);
  });
  it('persists the spec and agrees on archive, action and alert text', async () => {
    const h = ruleHarness();
    const text = config(preset(1).pattern);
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
    h.jev.on.topicMeaning = true;
    h.jev.values[ruleSubject(id)] = 1;
    h.say('Something else');
    h.say('Orbit restock');
    await settleAsync();
    expect(h.jev.requests).toHaveLength(1);
    expect(h.probe.runs).toHaveLength(1);
  });
});
