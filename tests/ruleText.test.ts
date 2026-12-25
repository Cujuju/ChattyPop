import { beforeEach, describe, expect, it } from 'vitest';
import { buildPattern, EMPTY_PATTERN_SPEC, workshop } from '@cujuju/solidjs-pattern-workshop/engine';
import { SETTINGS_KEYS } from '@shared/settings';
import { ruleSubject } from '@shared/rules';
import { ARRIVAL, type TextMessage } from '../src/core/arrival';
import { compressRawJson, setSetting } from '../src/core/db';
import { storeDerivedText, storeLinkText } from '../src/core/derivedText';
import { addedTextArrival, textMessage } from '../src/core/queries/messageText';
import { settleAsync } from './helpers';
import { probeRule, ruleHarness, runsOf, type Harness, previewText } from './ruleHarness';

const URL = 'https://x.com/i/status/123';
const BOT = { id: 'bot', username: 'Twitter', bot: true };
let h: Harness;
beforeEach(() => { h = ruleHarness(); });

const watch = (pattern: string) => h.rules.create(probeRule({ text: { pattern, spec: null } }));
const preview = (pattern: string) => previewText(h.rules, pattern).hits;
const checkAdded = (id: string, askJev = true) =>
  h.matcher.check(textMessage(h.db, id)!, addedTextArrival(h.db, id, Date.now()), askJev);

describe('rule text', () => {
  it('matches the bot card, not a bare share of the same URL, in live runs, history and preview', () => {
    const id = watch('quartz');
    h.say(URL);
    const bot = h.say('', { extra: { author: BOT, embeds: [{ url: URL, description: 'quartz rally' }] } });
    expect(runsOf(h, id)).toEqual([[bot.id, true, ['done']]]);
    expect(preview('quartz')).toMatchObject([{ messageId: bot.id, text: 'quartz rally' }]);
    const history = h.engine.kinds.history('ruleprobe.instant', id)!.matches();
    expect(history.map(({ m }) => m.content)).toEqual(['quartz rally']);
    expect(h.rules.runs(id, 1)[0]?.snippet).toBe('quartz rally');
    expect(h.probe.runs[0]?.event).toMatchObject({ m: { content: 'quartz rally', linked: '' } });
  });

  it('reads an embed without a URL and checks all required and excluded terms across the message', () => {
    const pattern = buildPattern({ ...EMPTY_PATTERN_SPEC, allOf: ['watch', 'quartz'], noneOf: ['sold'] });
    const id = watch(pattern);
    const card = { title: 'Market', fields: [{ name: 'Mineral', value: 'quartz' }] };
    const hit = h.say('watch', { extra: { embeds: [card] } });
    h.say('watch', { extra: { embeds: [{ ...card, footer: { text: 'sold' } }] } });
    expect(runsOf(h, id)).toEqual([[hit.id, true, ['done']]]);
    expect(preview(pattern).map((p) => p.messageId)).toEqual([hit.id]);
  });

  it('applies capture filters and templates to a bot embed in the pattern workshop', () => {
    const spec = workshop();
    spec.manual = { body: 'quartz (?<price>[0-9]+)', flags: '' };
    spec.template = 'Price {price}';
    spec.field = 'price';
    spec.filter = 'below';
    spec.amount = 50;
    const text = { pattern: '', spec: null, workshop: spec };
    const id = h.rules.create(probeRule({ text }));
    const m = h.say('', { extra: { author: BOT, embeds: [{ description: 'quartz 40' }] } });
    h.say('', { extra: { author: BOT, embeds: [{ description: 'quartz 60' }] } });
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
    expect(h.probe.runs[0]?.event).toMatchObject({ hit: { highlight: { excerpt: 'Price 40' } } });
    expect(previewText(h.rules, text).hits.map((p) => p.messageId)).toEqual([m.id]);
  });

  describe('a mention', () => {
    const ALICE = { id: '123456789012345678', username: 'alice', global_name: 'Alice' };
    const tag = (text: string) => h.say(text, { extra: { mentions: [ALICE] } });
    const runs = (id: number) => runsOf(h, id).map(([message]) => message);

    it('counts as the name it shows for an excluded word, in live runs and the preview', () => {
      const pattern = buildPattern({ ...EMPTY_PATTERN_SPEC, anyOf: ['deal'], noneOf: ['alice'] });
      const id = watch(pattern);
      const kept = h.say('deal with Bob');
      tag(`deal with <@${ALICE.id}>`);
      expect(runs(id)).toEqual([kept.id]);
      expect(preview(pattern).map((p) => p.messageId)).toEqual([kept.id]);
    });

    it('is not the number a filter compares', () => {
      const spec = workshop();
      spec.manual = { body: 'selling', flags: 'i' };
      spec.filter = 'above';
      spec.amount = 500;
      const id = h.rules.create(probeRule({ text: { pattern: '', spec: null, workshop: spec } }));
      tag(`<@${ALICE.id}> selling for 45`);
      const dear = tag(`<@${ALICE.id}> selling for 900`);
      expect(runs(id)).toEqual([dear.id]);
    });

    it.each([
      ['a custom emoji', '<:coin:142424242424242429>'],
      ['a role', '<@&142424242424242429>'],
      ['someone unknown', '<@142424242424242429>'],
      ['an unknown channel', '<#142424242424242429>'],
    ])('and %s have no digits to match or compare', (_what, token) => {
      const spec = workshop();
      spec.manual = { body: 'selling', flags: 'i' };
      spec.filter = 'above';
      spec.amount = 500;
      const ids = [watch('42'), h.rules.create(probeRule({ text: { pattern: '', spec: null, workshop: spec } }))];
      h.say(`${token} selling for 45`);
      expect(ids.map(runs)).toEqual([[], []]);
    });

    it('named by its id as an exclusion keeps the rule from firing', () => {
      const id = watch(buildPattern({ ...EMPTY_PATTERN_SPEC, anyOf: ['selling'], noneOf: [`<@${ALICE.id}>`] }));
      tag(`selling <@${ALICE.id}>`);
      const kept = h.say('selling to Bob');
      expect(runs(id)).toEqual([kept.id]);
    });

    it.each(['/42|<3/', '/42|a < b/', '/42|<\\s*50/', '/42|<(?:\\s|5)/', '/42|<[\\d ]/'])('has no digits for a pattern whose `<` is not a token: %s', (pattern) => {
      const id = watch(pattern);
      h.say('hi <@142424242424242429>');
      expect(runs(id)).toEqual([]);
    });

    it.each(['/alice|<\\s*50/i', '/alice|<\\w+>/i', '/alice|<\\/div>/i'])('is still its name for a pattern with a `<` of its own: %s', (pattern) => {
      const id = watch(pattern);
      const tagged = tag(`hi <@${ALICE.id}>`);
      expect(runs(id)).toEqual([tagged.id]);
    });

    it.each(['/<[@#]!?\\d+>/', '/<(@|#)\\d+>/', '/<(?:t:|@)\\d+>/', '/<\\@\\d+>/', '/<?@\\d+>?/', '/<\\W\\d+>/', '/<(?<kind>[@#])\\d+>/', '/<\\x40\\d+>/', '/<\\s*@\\d+>/', '/\\d{17,20}/', '/[0-9]{18}/', `<@${ALICE.id}>`, ALICE.id])('still matches a pattern written for it: %s', (pattern) => {
      const id = watch(pattern);
      expect(runs(id)).toEqual([]);
      const tagged = tag(`hi <@${ALICE.id}>`);
      expect(runs(id)).toEqual([tagged.id]);
    });
  });

  it.each([
    ['/<a?:coin:\\d+>/', '<:coin:142424242424242429>'],
    ['/<t:\\d+:R>/', '<t:1700042000:R>'],
    ['/<@&\\d+>/', '<@&142424242424242429>'],
  ])('matches a pattern written for a token as Discord sends it: %s', (pattern, token) => {
    const id = watch(pattern);
    const m = h.say(`now ${token}`);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
  });

  it('reads compressed cards during catch-up and respects hidden references in the archive', async () => {
    const m = h.say('', { extra: { embeds: [{ description: 'quartz in <#c2>' }] } });
    h.db.prepare('UPDATE messages SET raw_json = ? WHERE id = ?').run(compressRawJson(JSON.stringify(m)), m.id);
    const id = watch('quartz');
    await h.matcher.catchUpJudgments();
    expect(h.probe.runs.some((run) => run.rule.id === id && run.event.kind === 'message' && run.event.m.id === m.id)).toBe(true);
    expect(preview('quartz')).toHaveLength(1);
    h.db.prepare("UPDATE channels SET hide_in_privacy = 1 WHERE id = 'c2'").run();
    setSetting(h.db, SETTINGS_KEYS.privacyMode, true);
    expect(preview('quartz')).toEqual([]);
    expect(h.engine.kinds.history('ruleprobe.instant', id)!.matches()).toEqual([]);
  });

  it('runs on hidden messages while keeping them out of the editor and run list', () => {
    const id = watch('quartz');
    h.db.prepare("UPDATE channels SET hide_in_privacy = 1 WHERE id = 'c2'").run();
    setSetting(h.db, SETTINGS_KEYS.privacyMode, true);
    const m = h.say('', { channel: 'c2', extra: { author: BOT, embeds: [{ description: 'quartz' }] } });
    expect(h.probe.runs).toHaveLength(1);
    expect(preview('quartz')).toEqual([]);
    expect(runsOf(h, id)).toEqual([]);
    setSetting(h.db, SETTINGS_KEYS.privacyMode, false);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
  });

  it('checks plugin judgments against the same archive text the plugin asked about', async () => {
    const m = h.say(URL, { extra: { embeds: [{ url: URL, author: { name: 'Writer' }, description: 'quartz' }] } });
    const row = h.db.prepare(`SELECT id, channel_id AS channelId, author_id AS authorId, ts, text AS content, linked
      FROM archive_all_messages WHERE id = ?`).get(m.id) as TextMessage;
    expect(row.linked).toBe('quartz');
    expect(textMessage(h.db, m.id)?.linked).toBe('Writer\nquartz');
    h.jev.values.range = 1;
    const ask = () => h.probe.context().jev.judgments.judgeNow(h.jev, row, {
      range: { type: 'noul', instructions: 'Is quartz mentioned?' },
    });
    expect((await ask()).answers.range).toMatchObject({ noul: 1 });
    h.archive.applyUpdate({ id: m.id, channel_id: m.channel_id, embeds: [{ url: URL, description: 'coal' }] });
    expect((await ask()).answers).toEqual({});
  });

  it('checks late previews and changed descriptions even when the link count stays the same', () => {
    const id = watch('quartz');
    const m = h.say('', { extra: { author: BOT, embeds: [{ url: URL, title: 'News' }] } });
    const update = { id: m.id, channel_id: m.channel_id, embeds: [{ url: URL, title: 'News', description: 'quartz' }] };
    h.archive.applyUpdate(update);
    h.archive.applyUpdate(update);
    h.archive.ingestMessages([{ ...m, ...update }], ARRIVAL.sync);
    const late = h.say('');
    h.archive.ingestMessages([{ ...late, embeds: [{ description: 'quartz' }] }], ARRIVAL.sync);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']], [late.id, true, ['done']]]);
  });

  it('checks a fetched post that fills in a clipped preview, once', () => {
    const id = watch('quartz');
    const m = h.say(URL, { extra: { embeds: [{ url: URL, title: 'News' }] } });
    const store = () => storeLinkText(h.db, URL, 'probe', 'Full post about quartz');
    for (const messageId of store()) checkAdded(messageId);
    expect(store()).toEqual([]);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
    expect(preview('quartz')[0]?.text).toContain('Full post');
  });

  it('uses transcripts and translations as they settle, even when translation skips Jev', () => {
    const original = watch('bonjour');
    const translated = watch('hello');
    const m = h.say('');
    storeDerivedText(h.db, m.id, 'transcription:voice', 1, 'bonjour');
    checkAdded(m.id);
    storeDerivedText(h.db, m.id, 'translation:voice', 2, 'hello');
    checkAdded(m.id, false);
    for (const id of [original, translated]) expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
    expect(preview('hello')[0]?.text).toBe('bonjour hello');
  });

  it('asks meaning rules about an embed-only post and skips image-only cards', async () => {
    h.jev.on.topicMeaning = true;
    const id = h.rules.create(probeRule({ meaning: 'minerals' }));
    h.jev.values = { [ruleSubject(id)]: 1 };
    h.say('', { extra: { embeds: [{ image: { url: URL } }] } });
    h.db.prepare("UPDATE channels SET local_ai_only = 1 WHERE id = 'c2'").run();
    h.say('', { channel: 'c2', extra: { embeds: [{ description: 'private quartz' }] } });
    const m = h.say('', { extra: { author: BOT, embeds: [{ description: 'quartz' }] } });
    await settleAsync();
    expect(h.jev.requests).toHaveLength(1);
    expect(h.jev.requests[0]!.state).toMatchObject({ message: expect.stringContaining('quartz') });
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
  });
});
