// A failed Jev request: which failures are asked again, how long a retry may wait, and what counts as Jev failing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MS_PER_HOUR, MS_PER_MIN, MS_PER_S } from '@shared/units';
import type { DecisionProvider, Question } from '../src/core/ai/decisions';
import { JEV_MAX_IN_FLIGHT, JevProvider, openRouterJevRoute } from '../src/core/ai/jev';
import { scopedDecider } from '../src/core/ai/readScope';
import { ARRIVAL } from '../src/core/arrival';
import { hostRuleStack, ruleInput, runsOf } from './hostRules';
import { rawMessage, seedArchive, tempDb } from './helpers';

const QUESTION: Question = { type: 'noul', instructions: 'Is `message` about keyboards?' };
/** Longer than any wait between tries. */
const LONG_MS = 10 * MS_PER_MIN;

type Reply = () => unknown;
const answered = (body: string) => ({
  ok: true, status: 200, headers: new Headers(),
  json: async () => ({ answers: Object.fromEntries(Object.keys(JSON.parse(body).questions).map((k) => [k, { type: 'noul', noul: 0.9 }])) }),
});
const http = (status: number, retryAfterS?: number): Reply => () => ({
  ok: false, status, headers: new Headers(retryAfterS ? { 'retry-after': String(retryAfterS) } : {}), json: async () => ({}),
});
const rejects = (error: Error): Reply => () => { throw error; };

let provider: JevProvider;
let jev: DecisionProvider;
/** Replies to the next requests, in order; answered once they run out. */
let replies: Reply[];
let sent: number;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  replies = [];
  sent = 0;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent++;
    return replies.shift()?.() ?? answered(init.body);
  });
  provider = new JevProvider(() => undefined);
  jev = provider.via(openRouterJevRoute({ id: 'k', label: 'K', key: 'sk', hint: '…', models: [], anyModel: true }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** One request's outcome, readable while it still waits. */
function ask(signal?: AbortSignal): { state: string } {
  const outcome = { state: 'waiting' };
  jev.decide({ state: 'x', questions: { q: QUESTION }, ...(signal ? { signal } : {}) }).then(() => (outcome.state = 'answered'), () => (outcome.state = 'failed'));
  return outcome;
}

describe('a live alert whose Jev request fails once', () => {
  const lost: [string, Reply][] = [
    ['a server error', http(500)],
    ['no available provider', http(503)],
    ['a timeout reported by the service', http(408)],
    ['a dropped connection', rejects(new TypeError('fetch failed'))],
    ['no response in time', rejects(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
    ['a connection cut mid-answer', () => ({ ok: true, status: 200, headers: new Headers(), json: () => Promise.reject(new TypeError('terminated')) })],
    ['a rate limit that ends in a minute', http(429, 60)],
  ];
  /** A rule with a Jev question, and a message that arrives live and matches it. */
  const alerting = async () => {
    const db = tempDb();
    const stack = hostRuleStack(db, () => undefined, (f) => (f === 'ruleQuestions' ? jev : null));
    const archive = seedArchive(db, [{ id: 'c1' }], { onText: (m, a) => stack.matcher.check(m, a) });
    const rule = stack.rules.create(ruleInput(
      [{ id: 'a1', type: 'command', config: { pluginId: 'x', commandId: 'y', lookbackMs: 1000 } }],
      { match: { jev: { type: 'noul', question: 'About keyboards?', yes: '', no: '', minProbability: 0.5 } } },
    ));
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    return async (reply: Reply) => {
      replies = [reply];
      sent = 0;
      const m = rawMessage('c1', Date.now(), 'new keycaps');
      archive.ingestMessages([m], ARRIVAL.gateway);
      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(runsOf(stack, rule).map(([id, live]) => [id, live])).toEqual([[m.id, true]]);
      expect(sent).toBe(2);
    };
  };
  it.each(lost)('still fires, live, after %s', async (_name, reply) => (await alerting())(reply));

  it('still fires when the last thing known of Jev is an outage hours ago', async () => {
    const alert = await alerting();
    replies = Array.from({ length: 3 }, () => http(503));
    ask();
    await vi.advanceTimersByTimeAsync(3 * MS_PER_HOUR);
    await alert(http(503));
  });
});

describe('waiting to ask Jev again', () => {
  it('fails at once when told to wait past the live window, leaving the slots to other requests', async () => {
    replies = Array.from({ length: JEV_MAX_IN_FLIGHT }, () => http(429, 3600));
    const limited = Array.from({ length: JEV_MAX_IN_FLIGHT }, () => ask());
    const next = ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(limited.map((r) => r.state)).toEqual(limited.map(() => 'failed'));
    expect(next.state).toBe('answered');
  });

  it('fails once the waits together pass the live window', async () => {
    replies = [http(429, 60), http(429, 60)];
    const limited = ask();
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    expect(limited.state).toBe('failed');
    expect(sent).toBe(2);
  });

  it('ends with its caller’s cancel, which is not Jev failing', async () => {
    replies = Array.from({ length: JEV_MAX_IN_FLIGHT }, () => http(429, 30));
    const off = new AbortController();
    const cancelled = Array.from({ length: JEV_MAX_IN_FLIGHT }, () => ask(off.signal));
    const next = ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(next.state).toBe('waiting');
    off.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled.map((r) => r.state)).toEqual(cancelled.map(() => 'failed'));
    expect(next.state).toBe('answered');
    expect(provider.lastError).toBeNull();
  });

  it('keeps the last error when a request is cancelled in flight while Jev is down', async () => {
    replies = Array.from({ length: 3 }, () => http(503));
    ask();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    const outage = provider.lastError;
    const off = new AbortController();
    replies = [() => new Promise((_, reject) => off.signal.addEventListener('abort', () => reject(off.signal.reason)))];
    const cancelled = ask(off.signal);
    await vi.advanceTimersByTimeAsync(0);
    off.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled.state).toBe('failed');
    expect(outage?.message).toMatch(/^Jev: /);
    expect(provider.lastError).toBe(outage);
  });

  it('asks once per request while Jev stays down, and tries again after its next answer', async () => {
    const REQUESTS = 40;
    const TRIES = 3;
    replies = Array.from({ length: REQUESTS * TRIES }, () => http(503));
    const all = Array.from({ length: REQUESTS }, () => ask());
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(all.every((r) => r.state === 'failed')).toBe(true);
    expect(sent).toBeLessThanOrEqual(REQUESTS + JEV_MAX_IN_FLIGHT * (TRIES - 1));

    replies = [];
    ask();
    await vi.advanceTimersByTimeAsync(0);
    replies = [http(503)];
    const later = ask();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(later.state).toBe('answered');
  });
});

it('a request the local-AI-only policy refuses is not shown as Jev’s last error', async () => {
  const db = tempDb();
  const archive = seedArchive(db, [{ id: 'c1' }]);
  const queued = scopedDecider(jev, () => db);
  for (let i = 0; i < JEV_MAX_IN_FLIGHT; i++) ask();
  const refused = queued.decide({ state: 'x', questions: { q: QUESTION }, reads: ['c1'] });
  archive.setChannelPolicy('c1', { localAiOnly: true, textTier: null });
  await expect(refused).rejects.toThrow('local AI only');
  expect(provider.lastError).toBeNull();
});
