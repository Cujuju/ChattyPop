// A Jev answer belongs to the question it answered: one that changed or went away meanwhile is neither stored nor acted on.
import { describe, expect, it, vi } from 'vitest';
import type { RawMessage } from '@shared/discord';
import { MS_PER_DAY } from '@shared/units';
import type { DecisionRequest, DecisionResult, Question } from '../src/core/ai/decisions';
import { ARRIVAL, type Arrival } from '../src/core/arrival';
import type { Db } from '../src/core/db';
import { storeDerivedText } from '../src/core/derivedText';
import { MESSAGES_PER_REQUEST } from '../src/core/jev/messageJudge';
import { registerMessageQuestion } from '../src/core/jev/messageQuestions';
import { addedTextArrival, textMessage } from '../src/core/queries/messageText';
import type { FakeJev } from './fakeJev';
import { rawMessage, settleAsync } from './helpers';
import { probeRule, ruleHarness, runsOf, type Harness } from './ruleHarness';

/** Holds Jev's requests while `holding`; `release` answers the held ones in the order they were asked. */
function holdJev(jev: FakeJev) {
  const decide = jev.decide.bind(jev);
  const held: (() => void)[] = [];
  const state = { holding: true, release: () => held.splice(0).forEach((answer) => answer()) };
  jev.decide = (<Q extends Record<string, Question>>(req: DecisionRequest<Q>): Promise<DecisionResult<Q>> =>
    state.holding
      ? new Promise((resolve, reject) => held.push(() => void decide(req).then(resolve, reject)))
      : decide(req)) as FakeJev['decide'];
  return state;
}

/** Answers yes to every question whose text mentions `word`, and no to the rest. */
const yesAbout = (word: string) => (req: DecisionRequest<Record<string, Question>>) =>
  Object.fromEntries(Object.entries(req.questions).map(([k, q]) => [k, { type: 'noul', noul: JSON.stringify(q).includes(word) ? 0.99 : 0.01 }]));

const judgments = (db: Db, messageId: string) =>
  db.prepare('SELECT subject, value FROM jev_judgments WHERE message_id = ? ORDER BY subject').all(messageId);

/** A plugin's switch for its per-message question. */
const FEATURE = 'r2.stocks';
/** A per-message question a plugin registers while on; returns its removal (the plugin turning off). */
const stocksQuestion = () =>
  registerMessageQuestion({ subject: 'r2:stocks', feature: FEATURE, question: () => ({ type: 'noul', instructions: 'Does it mention a stock?' }) });

it('drops an answer to a rule question edited while Jev was asked, so it neither acts nor is stored', async () => {
  const h = ruleHarness();
  h.jev.on.topicMeaning = true;
  h.jev.answer = yesAbout('group buys');
  const input = probeRule({ meaning: 'group buys' });
  const id = h.rules.create(input);
  const hold = holdJev(h.jev);
  const m = h.say('GB closes friday');
  h.rules.update(id, probeRule({ meaning: 'keyboard reviews' }));
  await h.matcher.catchUpJudgments();
  hold.release();
  await settleAsync();
  expect(runsOf(h, id)).toEqual([]);
  expect(judgments(h.db, m.id)).toEqual([{ subject: `rule:${id}`, value: 0.01 }]);
});

/** Holds each Jev request until its answer is released by index (in asked order), so answers can arrive out of order. */
function holdEach(jev: FakeJev) {
  const decide = jev.decide.bind(jev);
  const held: (() => void)[] = [];
  jev.decide = (<Q extends Record<string, Question>>(req: DecisionRequest<Q>): Promise<DecisionResult<Q>> =>
    new Promise((resolve, reject) => held.push(() => void decide(req).then(resolve, reject)))) as FakeJev['decide'];
  return { held, release: async (i: number) => { held[i]!(); await settleAsync(); } };
}

/** Text that takes an announcement back. */
const RETRACTION = 'never mind';
/** Answers yes when the message asked about announces a group buy it doesn't take back, and no otherwise. */
const yesUnlessRetracted = (req: DecisionRequest<Record<string, Question>>) => {
  const said = JSON.stringify(req.state);
  return Object.fromEntries(Object.keys(req.questions).map((k) => [k, { type: 'noul', noul: said.includes('GB opens') && !said.includes(RETRACTION) ? 0.99 : 0.01 }]));
};

describe('an answer about text the message no longer has', () => {
  for (const [change, newer] of [
    ['an edit', (h: Harness, m: RawMessage) => h.archive.ingestMessages([{ ...m, content: `${RETRACTION}, withdrawn` }], ARRIVAL.gateway)],
    [
      'later derived text',
      (h: Harness, m: RawMessage) => {
        storeDerivedText(h.db, m.id, 'p:transcript', 1, `${RETRACTION}, cancelled`);
        h.matcher.check(textMessage(h.db, m.id)!, addedTextArrival(h.db, m.id, Date.now()));
      },
    ],
  ] as const) {
    it(`arriving after the answer for ${change} is neither stored nor acted on`, async () => {
      const h = ruleHarness();
      h.jev.on.topicMeaning = true;
      h.jev.answer = yesUnlessRetracted;
      const id = h.rules.create(probeRule({ meaning: 'group buys' }, { gates: { edits: true } }));
      const hold = holdEach(h.jev);
      const m = h.say('GB opens friday');
      newer(h, m);
      expect(hold.held).toHaveLength(2);
      await hold.release(1); // the newer text's answer first
      await hold.release(0);
      expect(runsOf(h, id)).toEqual([]);
      expect(judgments(h.db, m.id)).toEqual([{ subject: `rule:${id}`, value: 0.01 }]);
    });
  }
});

describe('a rule that skips edited messages', () => {
  const setup = () => {
    const h = ruleHarness();
    h.jev.on.topicMeaning = true;
    h.jev.answer = yesUnlessRetracted;
    return { h, id: h.rules.create(probeRule({ meaning: 'group buys' }, { gates: { edits: false } })), hold: holdEach(h.jev) };
  };
  const edit = (h: Harness, m: RawMessage, content: string) => h.archive.ingestMessages([{ ...m, content }], ARRIVAL.gateway);

  it('judges the newer text when edits come before its answer, and acts once', async () => {
    const { h, id, hold } = setup();
    const m = h.say('GB opens firday');
    edit(h, m, 'GB opens friday');
    edit(h, m, 'GB opens friday!');
    expect(hold.held).toHaveLength(3);
    for (const i of [0, 1, 2]) await hold.release(i);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
    expect(judgments(h.db, m.id)).toEqual([{ subject: `rule:${id}`, value: 0.99 }]);
  });

  it('judges an edit made while catch-up asks about the message', async () => {
    const { h, id, hold } = setup();
    h.jev.on.topicMeaning = false; // sent while Jev was off, so only catch-up asks
    const m = h.say('GB opens firday');
    h.jev.on.topicMeaning = true;
    await h.matcher.catchUpJudgments();
    expect(hold.held).toHaveLength(1);
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(2);
    await hold.release(0);
    await hold.release(1);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
    edit(h, m, 'GB opens friday!');
    expect(hold.held).toHaveLength(2);
  });

  it('asks nothing about an edit made after catch-up got its answer', async () => {
    const { h, hold } = setup();
    h.jev.on.topicMeaning = false;
    const m = h.say(RETRACTION);
    h.jev.on.topicMeaning = true;
    await h.matcher.catchUpJudgments();
    await hold.release(0);
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(1);
  });

  it('judges the newest text for a rule only, and still, while an answer for that rule is due', async () => {
    const { h, id, hold } = setup();
    const polls = h.rules.create(probeRule({ meaning: 'group buys' }, { gates: { edits: false }, narrow: { contains: ['poll'] } }));
    const poll = { question: { text: 'Join?' }, answers: [] };
    const change = (m: RawMessage, content: string, withPoll: boolean) => h.archive.ingestMessages([{ ...m, content, poll: withPoll ? poll : undefined } as RawMessage], ARRIVAL.gateway);
    const both = h.say('GB opens firday', { extra: { poll } as Partial<RawMessage> });
    change(both, 'GB opens', false);
    await hold.release(0); // an old text's answer leaves the newer question open
    change(both, 'GB opens friday', true);
    expect(hold.held).toHaveLength(3);
    for (const i of [1, 2]) await hold.release(i);
    expect(runsOf(h, polls)).toEqual([[both.id, true, ['done']]]);

    const plain = h.say('GB opens firday'); // never reached the poll rule, so an edit doesn't either
    change(plain, 'GB opens friday', true);
    for (const i of [3, 4]) await hold.release(i);
    expect(runsOf(h, id).map(([message]) => message)).toEqual(expect.arrayContaining([both.id, plain.id]));
    expect(runsOf(h, polls)).toHaveLength(1);
  });

  it('judges an edit made while a run on past messages asks about one older than live judging takes', async () => {
    const { h, id, hold } = setup();
    const m = rawMessage('c1', Date.now() - 2 * MS_PER_DAY, 'GB opens firday');
    h.archive.ingestMessages([m], ARRIVAL.sync);
    expect(hold.held).toHaveLength(0);
    const run = h.matcher.rejudge([textMessage(h.db, m.id)!], new Set([`rule:${id}`]));
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(2);
    await hold.release(0);
    await hold.release(1);
    await run;
    expect(judgments(h.db, m.id)).toEqual([{ subject: `rule:${id}`, value: 0.99 }]);
    edit(h, m, 'GB opens friday!');
    expect(hold.held).toHaveLength(2);
  });

  it('asks an edited message older than live judging takes only what the run asks about it', async () => {
    const { h, id, hold } = setup();
    h.jev.on.ruleQuestions = true;
    h.rules.create(probeRule({ jev: { type: 'noul', question: 'Group buy?', yes: '', no: '', minProbability: 0.5 } }));
    const m = rawMessage('c1', Date.now() - 2 * MS_PER_DAY, 'GB opens firday');
    h.archive.ingestMessages([m], ARRIVAL.sync);
    const run = h.matcher.rejudge([textMessage(h.db, m.id)!], new Set([`rule:${id}`]));
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(2);
    await hold.release(0);
    await hold.release(1);
    await run;
    expect(h.jev.requests.map((r) => Object.keys(r.questions))).toEqual([[`rule:${id}`], [`rule:${id}`]]);
  });

  /** A run on enough recent messages for two requests, the second about one message saying `last`; its answer is in, the first request's isn't. */
  const secondAnswered = async (last: string) => {
    const { h, id, hold } = setup();
    h.jev.on.topicMeaning = false; // sent while Jev was off, so only the run asks
    const all = [...Array.from({ length: MESSAGES_PER_REQUEST }, () => 'lunch'), last].map((text) => h.say(text));
    h.jev.on.topicMeaning = true;
    const run = h.matcher.rejudge(all.map((m) => textMessage(h.db, m.id)!), new Set([`rule:${id}`]));
    await vi.waitFor(() => expect(hold.held).toHaveLength(2));
    await hold.release(1);
    return { h, id, hold, run, m: all.at(-1)! };
  };

  it('asks nothing about an edit made after its answer while a run waits for other answers', async () => {
    const { h, id, hold, run, m } = await secondAnswered('dinner');
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(2);
    await hold.release(0);
    await run;
    expect(runsOf(h, id)).toEqual([]);
  });

  it('judges an edit made while a match waits to act until a run has other answers', async () => {
    const { h, id, hold, run, m } = await secondAnswered('GB opens firday');
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(3);
    await hold.release(0);
    await run;
    await hold.release(2);
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
  });

  it('asks nothing about an edit made after its answer', async () => {
    const { h, id, hold } = setup();
    const m = h.say(RETRACTION);
    await hold.release(0);
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(1);
    expect(runsOf(h, id)).toEqual([]);
  });

  it('asks nothing about an edit made after its question failed', async () => {
    const { h, id } = setup();
    h.jev.decide = () => Promise.reject(new Error('provider down'));
    const m = h.say('GB opens firday');
    await settleAsync();
    const hold = holdEach(h.jev);
    edit(h, m, 'GB opens friday');
    expect(hold.held).toHaveLength(0);
    expect(runsOf(h, id)).toEqual([]);
  });
});

describe('a rule whose gates changed while Jev was asked', () => {
  const AUTHOR = '900000000000000001';
  const cases: [string, Arrival, Parameters<typeof probeRule>[1]][] = [
    ['its authors', ARRIVAL.gateway, { gates: { authorIds: ['900000000000000002'] } }],
    ['excluding the author', ARRIVAL.gateway, { gates: { authorIds: [AUTHOR], authorsNot: true } }],
    ['its server', ARRIVAL.gateway, { gates: { guildIds: ['g2'] } }],
    ['taking no missed messages', ARRIVAL.sync, { gates: { missed: false } }],
    ['its link narrowing', ARRIVAL.gateway, { narrow: { linkPlatforms: ['youtube'] } }],
  ];
  for (const [change, via, edited] of cases) {
    it(`acts on no message ${change} now excludes`, async () => {
      const h = ruleHarness();
      h.jev.on.topicMeaning = true;
      h.jev.answer = yesAbout('group buys');
      const id = h.rules.create(probeRule({ meaning: 'group buys' }));
      const hold = holdJev(h.jev);
      h.say('GB closes friday', { author: AUTHOR, via });
      h.rules.update(id, probeRule({ meaning: 'group buys' }, edited));
      hold.release();
      await settleAsync();
      expect(runsOf(h, id)).toEqual([]);
    });
  }

  it('acts when the edit excludes nothing', async () => {
    const h = ruleHarness();
    h.jev.on.topicMeaning = true;
    h.jev.answer = yesAbout('group buys');
    const id = h.rules.create(probeRule({ meaning: 'group buys' }));
    const hold = holdJev(h.jev);
    const m = h.say('GB closes friday', { author: AUTHOR });
    h.rules.update(id, probeRule({ meaning: 'group buys' }, { gates: { authorIds: [AUTHOR] } }));
    hold.release();
    await settleAsync();
    expect(runsOf(h, id)).toEqual([[m.id, true, ['done']]]);
  });
});

it('does not store a per-message answer that arrives after its plugin turned off, so turning it on asks again', async () => {
  const h = ruleHarness();
  h.jev.on[FEATURE] = true;
  h.jev.answer = yesAbout('stock');
  const off = stocksQuestion();
  const hold = holdJev(h.jev);
  const m = h.say('NVDA to the moon');
  off();
  hold.release();
  await settleAsync();
  expect(judgments(h.db, m.id)).toEqual([]);
  hold.holding = false;
  const offAgain = stocksQuestion();
  await h.matcher.catchUpJudgments();
  await settleAsync();
  expect(judgments(h.db, m.id)).toEqual([{ subject: 'r2:stocks', value: 0.99 }]);
  offAgain();
});
