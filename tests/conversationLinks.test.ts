// Conversation links: the rules and the chooser on their own, then the background job and the scorer over a real archive.
import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, MS_PER_MIN } from '@shared/units';
import { ARRIVAL } from '@core/arrival';
import { getSetting, setSetting, type Db } from '@core/db';
import { choose, fitSample, fitWeights } from '@core/conversations/chooser';
import { authorNameTokens, FEATURE_COUNT, FEATURES, messageFeatures, topicWords } from '@core/conversations/features';
import { FIT_MIN_REPLIES, saveChooser, storedChooser, type StoredChooser } from '@core/conversations/fit';
import { LINK_KIND, LINK_MIN_CONFIDENCE, linkMessages, type LinkInput } from '@core/conversations/linker';
import { ConversationLinkJob, LINKER_VERSION, LINKER_VERSION_KEY } from '@core/conversations/job';
import { channelReach, contextInputs, messageInput, REACH_FALLBACK_MS, REACH_MIN_REPLIES, replyInputWindows } from '@core/conversations/store';
import { isHeldOut, scoreReplyHoldout } from '@core/conversations/score';
import { PUBLIC_THREAD_TYPE, type RawMessage } from '@shared/discord';
import { FIXTURE_WEIGHTS, saveFixtureChooser } from './fixtures/conversationChooser';
import { rawMessage, seedArchive, tempDb } from './helpers';

const T0 = Date.UTC(2026, 8, 1, 12);
const REACH = 10 * MS_PER_MIN;
const msg = (id: string, authorId: string, minute: number, text = '', extra: Partial<LinkInput> = {}): LinkInput => ({
  id, authorId, ts: T0 + minute * MS_PER_MIN, replyTo: null, mentions: [], repliesToAuthor: null,
  words: topicWords(text), question: text.includes('?'), text, ...extra,
});
const link = (before: LinkInput[], messages: LinkInput[], options = {}) =>
  linkMessages(before, messages, { reachMs: REACH, weights: FIXTURE_WEIGHTS, thread: { firstId: 't1', starterId: 'starter' } }, options);
const kinds = (before: LinkInput[], messages: LinkInput[], options = {}) => link(before, messages, options).map((l) => [l.messageId, l.parentId, l.kind]);

describe('linker', () => {
  it('decides replies, a thread start, mentions and the author continuing by rule', () => {
    expect(kinds([], [
      msg('t1', 'ann', 0),
      msg('b1', 'bob', 1),
      msg('b2', 'bob', 2),
      msg('c1', 'cy', 3, '', { mentions: ['ann'] }),
      msg('d1', 'dee', 4, '', { replyTo: 'b1' }),
    ])).toEqual([
      ['t1', 'starter', LINK_KIND.thread],
      ['b1', 't1', LINK_KIND.inferred],
      ['b2', 'b1', LINK_KIND.continuation],
      ['c1', 't1', LINK_KIND.mention],
      ['d1', 'b1', LINK_KIND.reply],
    ]);
  });

  it('chooses the candidate the message shares a topic with over the newer ones', () => {
    const [chosen] = link([msg('q', 'ann', 0, 'anyone know about proxy settings?'), msg('x', 'cy', 1, 'lunch anyone'), msg('y', 'dee', 2, 'nice weather today')],
      [msg('m', 'bob', 3, 'proxy settings live under network')]);
    expect(chosen).toMatchObject({ parentId: 'q', kind: LINK_KIND.inferred });
    expect(chosen!.confidence).toBeGreaterThanOrEqual(LINK_MIN_CONFIDENCE);
  });

  it('starts a conversation when no candidate is likely enough (keeping the declined confidence) or none is within reach', () => {
    const crowd = Array.from({ length: 10 }, (_, i) => msg(`p${i}`, `u${i}`, i * 0.5));
    const [unsure] = link(crowd, [msg('m', 'zed', 5)]);
    expect(unsure).toMatchObject({ parentId: null, kind: LINK_KIND.start });
    expect(unsure!.confidence).toBeGreaterThan(0);
    expect(unsure!.confidence).toBeLessThan(LINK_MIN_CONFIDENCE);
    expect(link([msg('old', 'ann', 0)], [msg('m', 'bob', 30)])).toEqual([{ messageId: 'm', parentId: null, kind: LINK_KIND.start, confidence: 0 }]);
  });

  it('hides replies when scoring', () => {
    expect(kinds([msg('b1', 'bob', 0)], [msg('d1', 'dee', 1, '', { replyTo: 'b1' })], { hideReplies: true })).toEqual([['d1', 'b1', LINK_KIND.inferred]]);
  });

  it('does not inspect the current message’s reply facts when scoring', () => {
    const before = [msg('a', 'ann', 0), msg('b', 'bob', 1, '', { replyTo: 'a', repliesToAuthor: 'ann' })];
    const hidden = msg('m', 'cy', 2);
    const fail = () => { throw new Error('hidden reply metadata read'); };
    Object.defineProperties(hidden, { replyTo: { get: fail }, repliesToAuthor: { get: fail } });
    expect(link(before, [hidden], { hideReplies: true })).toEqual(link(before, [msg('m', 'cy', 2)], { hideReplies: true }));
  });
});

describe('chooser features', () => {
  const values = (m: LinkInput, candidates: LinkInput[]) => {
    const { rows } = fitSample(m, candidates, 0);
    expect(rows).toHaveLength(candidates.length * FEATURE_COUNT);
    return (index: number, feature: (typeof FEATURES)[number]) => rows[index * FEATURE_COUNT + FEATURES.indexOf(feature)];
  };

  it('matches distinctive terms, inflections, word fragments and normalized entities', () => {
    const rich = (id: string, author: string, minute: number, text: string, mentions: string[] = []) =>
      msg(id, author, minute, text, { ...messageFeatures(text, false), mentions });
    const m = rich('m', 'ann', 2, 'the AI PR db GPU iOS API fps v2 500 deploys stacktrace <#12> <a:old:43> https://WWW.example.com:8443/unique', ['ann', 'bob', 'cy']);
    const match = rich('match', 'bob', 0, 'and ai pr db gpu ios api fps v2 500 deploying trace <#12> <:new:43> example.com/other', ['ann', 'cy']);
    const unrelated = rich('unrelated', 'bob', 1, 'the and you lol <#43> <:old:12> https://other.com/unique', ['ann', 'bob']);
    const feature = values(m, [match, unrelated]);
    expect(m.words).toEqual(new Set('ai pr db gpu ios api fps v2 500 deploys stacktrace'.split(' ')));
    expect(feature(0, 'sharedWords')).toBeCloseTo(Math.log1p(9));
    expect(feature(0, 'sharedInflections')).toBeCloseTo(Math.LN2);
    expect(feature(0, 'sharedWordShare')).toBeCloseTo(10 / 11);
    expect(feature(0, 'sharedWordGrams')).toBeGreaterThan(0);
    for (const name of ['sharedMentions', 'sharedChannels', 'sharedEmoji']) expect(FEATURES).not.toContain(name);
    expect(feature(0, 'sharedHosts')).toBe(1);
    expect(feature(1, 'sharedHosts')).toBe(0);
    expect(feature(0, 'isTopLexicalMatch')).toBe(1);
    expect(feature(0, 'lexicalGapOverSecond')).toBeCloseTo(
      feature(0, 'sharedWords')! + feature(0, 'sharedInflections')! + feature(0, 'sharedWordGrams')!,
    );
    expect(feature(1, 'isTopLexicalMatch')).toBe(0);
    expect(feature(1, 'lexicalGapOverSecond')).toBe(0);
    expect(feature(0, 'sharedInflectionsDistance')).toBeCloseTo(Math.LN2 ** 2);
    expect(feature(1, 'sharedWords')).toBe(0);
    expect(feature(1, 'sharedWordGrams')).toBe(0);
  });

  it('finds word similarity across a typo without claiming a shared word', () => {
    const feature = values(msg('m', 'ann', 1, 'stacktrace'), [msg('c', 'bob', 0, 'stacktrase')]);
    expect(feature(0, 'sharedWords')).toBe(0);
    expect(feature(0, 'sharedInflections')).toBe(0);
    expect(feature(0, 'sharedWordGrams')).toBeGreaterThan(0);
  });

  it('matches distinctive name tokens in both directions and gives tied lexical matches no margin', () => {
    const m = msg('m', 'ann', 3, 'ALEX, thanks for the heads up', { authorNames: authorNameTokens('ANN_19', 'The Archivist') });
    const first = msg('a', 'bob', 1, 'Archivist, heads up', { authorNames: authorNameTokens('bobby', 'Alex') });
    const second = msg('b', 'cy', 2, 'no heads up', { authorNames: authorNameTokens('CY', 'Thanks 123') });
    const feature = values(m, [first, second]);
    expect(second.authorNames).toEqual([]);
    expect(feature(0, 'mentionsAuthorByName')).toBe(1);
    expect(feature(0, 'mentionedByName')).toBe(1);
    expect(feature(1, 'mentionsAuthorByName')).toBe(0);
    expect(feature(1, 'mentionedByName')).toBe(0);
    const tied = values(m, [first, { ...first, id: 'b', authorId: 'cy' }]);
    for (const index of [0, 1]) {
      expect(tied(index, 'isTopLexicalMatch')).toBe(0);
      expect(tied(index, 'lexicalGapOverSecond')).toBe(0);
    }
  });

  it('uses multi-hop reply trees and earlier directed interactions within the window', () => {
    const candidates = [
      msg('root', 'ann', 0),
      msg('asked', 'dan', 1, 'ready?'),
      msg('reply', 'bob', 2, '', { replyTo: 'root', repliesToAuthor: 'ann', mentions: ['ann'] }),
      msg('bob-again', 'bob', 3),
      msg('own-reply', 'ann', 4, '', { replyTo: 'asked', repliesToAuthor: 'dan', mentions: ['bob'] }),
      msg('leaf', 'cy', 5, '', { replyTo: 'reply', repliesToAuthor: 'bob' }),
      msg('other-leaf', 'dee', 6, '', { replyTo: 'own-reply', repliesToAuthor: 'ann' }),
      msg('outside-1', 'dan', 7, 'when?', { replyTo: 'missing' }),
      msg('outside-2', 'cy', 8, '', { replyTo: 'missing' }),
    ];
    const feature = values(msg('m', 'ann', 9), candidates);
    expect(feature(2, 'sameReplyTreeAsOwn')).toBe(1);
    expect(feature(2, 'latestInOwnReplyTree')).toBe(0);
    expect(feature(3, 'sameReplyTreeAsOwn')).toBe(1);
    expect(feature(5, 'latestInOwnReplyTree')).toBe(1);
    expect(feature(5, 'treeSize')).toBeCloseTo(Math.log1p(4));
    expect(feature(7, 'sameReplyTreeAsOwn')).toBe(0);
    expect(feature(7, 'treeSize')).toBeCloseTo(Math.LN2);
    expect(feature(1, 'authorRepliedToCandidateAuthor')).toBe(1);
    expect(feature(3, 'authorRepliedToCandidateAuthor')).toBe(0);
    expect(feature(2, 'candidateAuthorMentionedAuthor')).toBe(0);
    expect(feature(3, 'candidateAuthorMentionedAuthor')).toBe(1);
    expect(feature(3, 'authorMentionedCandidateAuthor')).toBe(1);
    expect(feature(2, 'unansweredAuthorReply')).toBe(0);
    expect(feature(6, 'unansweredAuthorReply')).toBe(1);
    expect(feature(1, 'questionUnanswered')).toBe(0);
    expect(feature(7, 'questionUnanswered')).toBe(1);
    const joined = values(msg('m', 'ann', 10), [...candidates, msg('mention', 'ed', 9, '', { mentions: ['bob'] })]);
    expect(joined(5, 'latestInOwnReplyTree')).toBe(0);
    expect(joined(9, 'latestInOwnReplyTree')).toBe(1);
    expect(joined(9, 'treeSize')).toBeCloseTo(Math.log1p(5));
  });
});

describe('chooser fit', () => {
  it('learns what the replies show and keeps the prior for a feature that never varies', () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const example = () => {
      const parent = Math.floor(random() * 5);
      const candidates = Array.from({ length: 5 }, (_, i) => msg(`c${i}`, `u${i}`, i, i === parent ? 'deploy pipeline' : `other${i} stuff`));
      return { m: msg('m', 'zed', 5, 'deploy pipeline broke'), candidates, parent };
    };
    const zeros = new Array<number>(FEATURE_COUNT).fill(0);
    const w = fitWeights(Array.from({ length: 600 }, example).map((e) => fitSample(e.m, e.candidates, e.parent)), zeros);
    expect(w[FEATURES.indexOf('sharedWords')]).toBeGreaterThan(1);
    expect(w[FEATURES.indexOf('mentionsAuthor')]).toBe(0);
    const held = Array.from({ length: 200 }, example);
    expect(held.filter((e) => choose(e.m, e.candidates, w).index === e.parent).length / held.length).toBeGreaterThan(0.95);
  });
});

const ann = { id: '100000000000000001', username: 'ann' };
const bob = { id: '100000000000000002', username: 'bob', global_name: 'Bobby' };
const cy = { id: '100000000000000003', username: 'cy' };
const say = (channel: string, minute: number, content: string, author = ann, extra: Partial<RawMessage> = {}): RawMessage =>
  rawMessage(channel, T0 + minute * MS_PER_MIN, content, { author, ...extra });
const replyTo = (parent: RawMessage): Partial<RawMessage> => ({ type: 19, message_reference: { message_id: parent.id } } as Partial<RawMessage>);

it('loads overlapping sampled windows with the same reach, order and reply facts as individual reads', () => {
  const db = tempDb();
  const archive = seedArchive(db, [{ id: 'c' }, { id: 'd' }]);
  const old = say('c', 0, 'outside the reach');
  const edge = say('c', 1, 'within reach', bob, replyTo(old));
  const first = say('c', 2, 'at the same time', cy, replyTo(edge));
  const second = { ...say('c', 2, 'reply at the same time', ann, replyTo(first)), id: (BigInt(first.id) + 1n).toString() };
  const later = say('c', 3, 'reply after the same time', bob, replyTo(second));
  const other = say('d', 0.5, 'other channel', cy);
  archive.ingestMessages([old, edge, first, second, later, other], ARRIVAL.sync);
  const requests = [later, second, other].map(({ id, channel_id }) => ({ id, channelId: channel_id, reachMs: MS_PER_MIN }));
  const windows = replyInputWindows(db, [...requests, { id: 'missing', channelId: 'c', reachMs: MS_PER_MIN }], 2);
  expect(windows).toEqual(requests.map(({ id, channelId, reachMs }) => {
    const m = messageInput(db, id)!;
    return { m, candidates: contextInputs(db, channelId, m, reachMs, 2) };
  }));
  expect(windows.map(({ candidates }) => candidates.map(({ id }) => id))).toEqual([[first.id, second.id], [edge.id, first.id], []]);
  expect(windows[1]!.candidates[0]!.repliesToAuthor).toBe(ann.id);
  expect(windows[1]!.candidates[0]!.authorNames).toEqual(['bob', 'bobby']);
});

const linksOf = (db: Db) => new Map((db.prepare('SELECT message_id AS id, parent_id AS parentId, kind FROM conversation_links').all() as
  { id: string; parentId: string | null; kind: string }[]).map((r) => [r.id, [r.parentId, r.kind]]));
const queued = (db: Db) => db.prepare('SELECT COUNT(*) FROM conversation_link_queue').pluck().get();
/** `count` question-and-answer pairs, ten minutes apart. */
const pairs = (count: number): RawMessage[] => Array.from({ length: count }, (_, i) => {
  const asked = say('c', i * 10, `question ${i}?`);
  // The answer's id low bits (Discord's per-process counter) alternate, so both halves of the score's split occur.
  const answer = say('c', i * 10 + 1, `answer ${i}`, bob, replyTo(asked));
  return [asked, { ...answer, id: (BigInt(answer.id) + BigInt(i)).toString() }];
}).flat();

describe('conversation link job', () => {
  it('links what ingest queues, relinks when older history arrives, and empties the queue', async () => {
    const db = tempDb();
    saveFixtureChooser(db);
    const archive = seedArchive(db, [{ id: 'c' }]);
    const job = new ConversationLinkJob(() => db);
    const q = say('c', 0, 'any tips for proxy settings?');
    const a = say('c', 2, 'check the network panel', bob, replyTo(q));
    const late = say('c', 3, 'thanks, that worked');
    archive.ingestMessages([q, a, late], ARRIVAL.gateway);
    await job.run();
    expect(linksOf(db).get(late.id)).toEqual([a.id, LINK_KIND.inferred]);
    expect(linksOf(db).get(a.id)).toEqual([q.id, LINK_KIND.reply]);
    // A history page delivers a question to her just before: the message after it is relinked.
    const between = say('c', 2.5, `<@${ann.id}> did the proxy settings work?`, cy);
    archive.ingestMessages([between], ARRIVAL.sync);
    await job.run();
    expect(linksOf(db).get(late.id)).toEqual([between.id, LINK_KIND.inferred]);
    expect(queued(db)).toBe(0);
  });

  it('relinks an edited message whose new text mentions someone', async () => {
    const db = tempDb();
    saveFixtureChooser(db);
    const archive = seedArchive(db, [{ id: 'c' }]);
    const job = new ConversationLinkJob(() => db);
    const b = say('c', 0, 'hi', bob);
    const c = say('c', 1, 'unrelated', cy);
    const a = say('c', 2, 'thoughts?');
    archive.ingestMessages([b, c, a], ARRIVAL.gateway);
    await job.run();
    expect(linksOf(db).get(a.id)).toEqual([c.id, LINK_KIND.inferred]);
    archive.ingestMessages([{ ...a, content: `thoughts <@${bob.id}>?`, edited_timestamp: new Date(T0 + 3 * MS_PER_MIN).toISOString() }], ARRIVAL.gateway);
    await job.run();
    expect(linksOf(db).get(a.id)).toEqual([b.id, LINK_KIND.mention]);
  });

  it('links a thread to the message it was started from', async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }]);
    const job = new ConversationLinkJob(() => db);
    const starter = say('c', 0, 'start a thread here');
    archive.ingestMessages([starter], ARRIVAL.gateway);
    archive.upsertThreads([{ id: starter.id, name: 'thread', type: PUBLIC_THREAD_TYPE, parent_id: 'c', last_message_id: null }], T0);
    const first = say(starter.id, 1, 'in the thread', bob);
    archive.ingestMessages([first], ARRIVAL.gateway);
    await job.run();
    expect(linksOf(db).get(first.id)).toEqual([starter.id, LINK_KIND.thread]);
  });

  it("measures a channel's reach from its own reply delays, else the archive's, else the fallback", async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'slow' }, { id: 'quiet' }]);
    const job = new ConversationLinkJob(() => db);
    expect(channelReach(db, 'slow')).toBe(REACH_FALLBACK_MS);
    const messages: RawMessage[] = [];
    for (let i = 0; i < REACH_MIN_REPLIES; i++) {
      const asked = say('slow', i * 300, `question ${i}`);
      messages.push(asked, say('slow', i * 300 + 60, `answer ${i}`, bob, replyTo(asked)));
    }
    archive.ingestMessages(messages, ARRIVAL.sync);
    await job.run();
    expect(channelReach(db, 'slow')).toBe(MS_PER_HOUR);
    expect(channelReach(db, 'quiet')).toBe(MS_PER_HOUR);
  });

  it('queues every channel once per linker version', () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }]);
    archive.ingestMessages([say('c', 0, 'one')], ARRIVAL.gateway);
    db.exec('DELETE FROM conversation_link_queue');
    const job = new ConversationLinkJob(() => db);
    job.start();
    expect(getSetting(db, LINKER_VERSION_KEY)).toBe(LINKER_VERSION);
    expect(db.prepare('SELECT channel_id FROM conversation_link_queue').pluck().all()).toEqual(['c']);
  });

  it("leaves a newer build's linker stamp and chooser alone on a shared profile", async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }]);
    archive.ingestMessages(pairs(FIT_MIN_REPLIES), ARRIVAL.sync);
    await new ConversationLinkJob(() => db).run();
    const newer = LINKER_VERSION + 1;
    setSetting(db, LINKER_VERSION_KEY, newer);
    const newerChooser: StoredChooser = { weights: [...FIXTURE_WEIGHTS], replies: FIT_MIN_REPLIES, linkerVersion: newer, sampleFromTs: T0 };
    saveChooser(db, newerChooser);
    const job = new ConversationLinkJob(() => db);
    job.start();
    expect(queued(db)).toBe(0);
    await job.run();
    expect(getSetting(db, LINKER_VERSION_KEY)).toBe(newer);
    expect(storedChooser(db, newer)).toEqual(newerChooser);
  });

  it('fits the chooser at the next start once enough replies are stored, then only when they double', async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }]);
    archive.ingestMessages(pairs(FIT_MIN_REPLIES), ARRIVAL.sync);
    await new ConversationLinkJob(() => db).run();
    expect(storedChooser(db, LINKER_VERSION)).toBeUndefined();
    await new ConversationLinkJob(() => db).run();
    expect(storedChooser(db, LINKER_VERSION)).toMatchObject({ replies: FIT_MIN_REPLIES, linkerVersion: LINKER_VERSION });
    expect(queued(db)).toBe(0);
    db.exec(`UPDATE settings SET value = json_set(value, '$.weights[0]', 9) WHERE key = 'conversations.chooser'`);
    await new ConversationLinkJob(() => db).run();
    expect(storedChooser(db, LINKER_VERSION)!.weights[0]).toBe(9);
    // The oldest fitted reply (the first answer) bounds the judge's held-out replies; a fit without it is refitted.
    expect(storedChooser(db, LINKER_VERSION)!.sampleFromTs).toBe(T0 + MS_PER_MIN);
    db.exec(`UPDATE settings SET value = json_remove(value, '$.sampleFromTs') WHERE key = 'conversations.chooser'`);
    await new ConversationLinkJob(() => db).run();
    expect(storedChooser(db, LINKER_VERSION)).toMatchObject({ sampleFromTs: T0 + MS_PER_MIN });
    expect(storedChooser(db, LINKER_VERSION)!.weights[0]).not.toBe(9);
  });

  it('reports the channels each run linked when the queue empties', async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }, { id: 'd' }]);
    const runs: string[][] = [];
    const job = new ConversationLinkJob(() => db, (ids) => runs.push(ids.sort()));
    archive.ingestMessages([say('c', 0, 'hi'), say('d', 1, 'hello')], ARRIVAL.sync);
    await job.run();
    await job.run();
    expect(runs).toEqual([['c', 'd'], []]);
  });

  it('scores hidden replies against what they answered, the previous-message baseline and conversation sizes', async () => {
    const db = tempDb();
    const archive = seedArchive(db, [{ id: 'c' }]);
    const messages = pairs(20);
    archive.ingestMessages(messages, ARRIVAL.gateway);
    await new ConversationLinkJob(() => db).run();
    const answers = messages.filter((m) => m.message_reference);
    const held = answers.filter((m) => isHeldOut(m.id)).length;
    expect(held).toBeGreaterThan(0);
    const score = await scoreReplyHoldout(db);
    expect(score).toMatchObject({ replies: held, previousExact: held, messages: 40, queuedChannels: 0, fit: { samples: answers.length - held } });
    expect(score.levels[0]).toMatchObject({ minConfidence: 0, exact: held, sameConversation: held, conversations: { count: 20, median: 2, max: 2, inRunaway: 0 } });
    expect(score.stored).toEqual({ [LINK_KIND.start]: 20, [LINK_KIND.reply]: 20 });
  });
});
