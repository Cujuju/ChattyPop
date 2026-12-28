import { describe, expect, it } from 'vitest';
import { buildPattern, EMPTY_PATTERN_SPEC, prepareText, type PatternSpec } from '@cujuju/solidjs-pattern-workshop/engine';
import { PatternText } from '../src/core/rules/patternText';

const ALICE = '<@123456789012345678>';
const BOB = '<@!142424242424242429>';
const STRANGER = '<@142424242424242429>';
const LATE_42 = '<@111111111111111142>';
const ROLE = '<@&142424242424242429>';
const OTHER_ROLE = '<@&242424242424242429>';
const COIN = '<:coin:142424242424242429>';
const JOSE = '<@555555555555555555>';
const NAMES: Record<string, string> = { [JOSE]: '@José', [ALICE]: '@Alice', [BOB]: '@Bob', '<#142424242424242429>': '#deals' };

const read = (pattern: string, text: string) => {
  const { re } = prepareText({ pattern, spec: null });
  return new PatternText(text, (token) => NAMES[token] ?? token).readBy(re);
};
const matches = (pattern: string, text: string) => !!prepareText({ pattern, spec: null }).check(read(pattern, text)).match;
const words = (spec: Partial<PatternSpec>) => buildPattern({ ...EMPTY_PATTERN_SPEC, ...spec });

describe('the text a pattern reads', () => {
  it('ignores required numbers split across both ends of the same id', () => {
    const both = words({ allOf: ['*42*', '*99*'] });
    expect(matches(both, 'hi <@137993856894514280>')).toBe(false);
    expect(matches(both, '42 99')).toBe(true);
  });

  it('keeps an unknown mention separate from the following word', () => {
    expect(matches('@here', `${STRANGER}here`)).toBe(false);
    expect(matches('@here', `${STRANGER}@here`)).toBe(true);
  });

  it.each([
    '42', '/42/', '/.*42.*/', '/(?=.*42)hi/', '/\\d+/', '/\\D*\\d+\\D*/', '/\\b\\d{3,}\\b/', '/\\d{10}/', '/[^\\w\\s]\\d+/',
    '/42|<3/', '/42|a < b/', '/42|<\\s*50/', '/42|<(?:\\s|5)/', '/42|<[\\d ]/', '/42|</', '/@\\d+/', '/#\\d+/', '/\\w:\\d+/', '/@.*42/', '/>\\s*\\d+/', '/~\\d+/', '/\\d+\\s*</',
    '/[a-z\\d]{16,24}/i', '/\\b[a-f0-9]{16,40}\\b/', '/\\w{15,}/', '/.{35,}/',
    ...['*42*', '*42', '142*'].map((glob) => words({ anyOf: [glob] })), words({ anyOf: ['*42*', '*111*'] }), '/(42)|(\\b\\d{3}\\b)/',
  ])('has no number, bracket or long word from a token: %s', (pattern) => {
    for (const token of [ALICE, BOB, STRANGER, LATE_42, '<@142424242424249>', ROLE, COIN, '<#142424242424242429>', '<t:1700042000:R>', '</buy now:142424242424242429>']) {
      expect(matches(pattern, `hi ${token} ok`), token).toBe(false);
    }
    expect(matches(pattern, `hi ${ALICE} 7 < 50 > 142 $42 ~42 @42 #42 a:42 42 1234567890 abcdefghij1234567890 abcdef1234567890`)).toBe(true);
  });

  it.each([
    ['/<@/', ALICE], ['/<@!?\\d+>/', BOB], ['/<[@#]!?\\d+>/', ALICE], ['/<(@|#)\\d+>/', ALICE], ['/<(?<kind>[@#])\\d+>/', ALICE],
    ['/<\\x40\\d+>/', ALICE], ['/<\\s*@\\d+>/', ALICE], ['/<\\W\\d+>/', ALICE], ['/<?@\\d+>?/', ALICE], ['/@\\d+>/', ALICE], ['/(?<=<@)\\d+/', ALICE], ['/@\\d{17,}/', ALICE], ['/<[^>]+>/', ALICE],
    ['/<@1234\\d+>/', ALICE], ['/\\d{17,20}/', ALICE], ['/[0-9]{18}/', ALICE], [words({ anyOf: ['<@1*>'] }), ALICE],
    ['/<@&\\d+>/', ROLE], ['/<a?:coin:\\d+>/', COIN], ['/<t:\\d+:R>/', '<t:1700042000:R>'], ['/<id:guide>/', '<id:guide>'],
    ['/<\\/buy now:\\d+>/', '</buy now:142424242424242429>'],
  ])('has the token as sent for a pattern about it: %s', (pattern, token) => {
    expect(matches(pattern, 'hi ok')).toBe(false);
    expect(matches(pattern, `hi ${token} ok`)).toBe(true);
  });

  it.each([ALICE, ALICE.slice(2, -1), words({ anyOf: ['99', ALICE] })])('has a token whose id the pattern spells out: %s', (pattern) => {
    expect(matches(pattern, `hi ${BOB}`)).toBe(false);
    expect(matches(pattern, `hi ${ALICE}`)).toBe(true);
  });

  it.each(['alice', '/alice|<\\s*50/i', '/alice|<\\w+>/i', '/alice|<\\/div>/i', '/alice|42/i', '/(.)\\1{14,}|alice/i'])('has the name people see: %s', (pattern) => {
    expect(matches(pattern, `hi ${ALICE}`)).toBe(true);
    expect(matches(pattern, `hi ${BOB}`)).toBe(false);
  });

  it.each(['/[^\\x00-\\x7f]/', '/\\P{ASCII}/u', '/josé|`/i', '/josé|\\^/i'])('has a name with letters beyond ASCII: %s', (pattern) => {
    expect(matches(pattern, `hi ${JOSE}`)).toBe(true);
    expect(matches(pattern, `hi ${ALICE}`)).toBe(false);
  });

  it('keeps an optional capture of a mention', () => {
    const prepared = prepareText({ pattern: '/hi(?: (?<who><@!?\\d+>))?/', spec: null });
    const text = new PatternText(`hi ${ALICE}`, (token) => NAMES[token] ?? token).readBy(prepared.re);
    expect(prepared.check(text).match?.groups?.who).toBe(ALICE);
  });

  it.each([
    ['a long id or a number it happens to have', '/\\d{17,20}|42/', `hi ${BOB}`, 'hi'],
    ['an id as they start or a number it happens to have', '/[1-9]\\d{16,19}|42/', `hi ${BOB}`, 'hi'],
    ['code or any mention', '/`[^`]+`|<@!?\\d+>/', `hi ${ALICE}`, 'hi'],
    ['about so many or any mention', '/~\\d+|<@!?\\d+>/', `hi ${ALICE}`, 'hi'],
    ['a number or any mention', '/42|<@!?\\d+>/', `hi ${BOB}`, 'hi'],
    ['a number or one mention', words({ anyOf: ['42', STRANGER] }), `hi ${STRANGER}`, `hi ${BOB}`],
    ['a name and a role', words({ allOf: ['alice', ROLE] }), `${ALICE} ${ROLE}`, `${ALICE} ${OTHER_ROLE}`],
    ['a name and two roles', words({ allOf: ['alice', ROLE, OTHER_ROLE] }), `${ALICE} ${ROLE} ${OTHER_ROLE}`, `${ALICE} ${ROLE}`],
    ['a name and any emoji', '/alice.*<:\\w+:\\d+>/i', `${ALICE} ${COIN}`, ALICE],
    ['one by name and one by id', words({ allOf: ['alice', BOB] }), `${ALICE} ${BOB}`, ALICE],
  ])('answers for %s', (_what, pattern, hit, miss) => {
    expect([matches(pattern, hit), matches(pattern, miss)]).toEqual([true, false]);
  });

  it.each([
    ['a name', words({ anyOf: ['selling'], noneOf: ['alice'] }), ALICE, BOB],
    ['an id', words({ anyOf: ['selling'], noneOf: [ALICE] }), ALICE, BOB],
    ['a number, or an id that has it', words({ anyOf: ['selling'], noneOf: ['42', STRANGER] }), STRANGER, BOB],
    ['every mention', '/^(?!.*<@).*selling/', ALICE, 'Bob'],
    ['every role, and a number the role happens to have', '/^(?!.*<@&\\d+>)(?!.*42).*selling/', ROLE, BOB],
    ['every role as their ids start, and a number', '/^(?!.*<@&[1-9]\\d+>)(?!.*42).*selling/', ROLE, BOB],
    ['every role, and code', '/^(?!.*`)(?!.*<@&).*selling/', ROLE, BOB],
    ['every emoji, and a number the emoji happens to have', '/^(?!.*<a?:)(?!.*42).*selling/', COIN, STRANGER],
    ['every role beside a name', '/^(?=.*alice)(?!.*<@&)(?!.*42).*selling/i', `${ALICE} ${ROLE}`, ALICE],
    ['letters beyond ASCII', '/^(?!.*[^\\x00-\\x7f]).*selling/', JOSE, ALICE],
    ['digits', '/^(?!.*\\d).*selling/', '42', ALICE],
    ['a bracket', '/^(?!.*<).*selling/', '< 42', ALICE],
  ])('rules out %s', (_what, pattern, out, kept) => {
    expect([matches(pattern, `selling ${out}`), matches(pattern, `selling ${kept}`)]).toEqual([false, true]);
  });

  it('writes every token as people read it for a plain word', () => {
    expect(read('/zebra/', `${ALICE} ${ROLE} ${COIN} </buy now:142424242424242429> 5`)).toBe('@Alice @& :coin: /buy now: 5');
    expect(read('/zebra/', 'a < b')).toBe('a < b');
  });
});
