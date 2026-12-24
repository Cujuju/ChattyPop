// Slowmode: once the owner is told a send failed, it posts only if they send it again. Only the page's fetch is fake.
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST_WINDOW_PASSED, type OwnerSend } from '@shared/compose';
import { MS_PER_MIN, MS_PER_S } from '@shared/units';
import { SEND_BASE_TIMEOUT_MS, createOutbox } from '../src/renderer/src/state/outboxQueue';
import { discordPage } from './helpers';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }));

const { DiscordApi } = await import('../src/main/discord/api');
const { forwardAsOwner, sendOwnerMessage } = await import('../src/main/discord/send');

const CHANNEL = '1000000000000000001';
const ACCOUNT = '900000000000000001';
/** Discord's error code for a post refused by the channel's slowmode. */
const SLOWMODE_CODE = 20016;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A channel with `slowS` of slowmode where the owner has just posted; Discord dedupes nonces. */
function setup(slowS: number) {
  let openAt = Date.now() + slowS * MS_PER_S;
  let nonce = 3000000000000000000n;
  const posted = new Map<string, string>();
  /** Answers given before slowmode is looked at. */
  const answers: { status: number; headers: Record<string, string>; body: string; afterMs?: number }[] = [];
  let lost = false;
  const page = discordPage(async (script) => {
    const q = JSON.parse(/const q = (\{.*\});/.exec(script)![1]!) as { body: { text: string } };
    const sent = JSON.parse(q.body.text) as { content: string; nonce: string };
    const answer = answers.shift();
    if (answer) {
      await new Promise((resolve) => setTimeout(resolve, answer.afterMs ?? 0));
      return answer;
    }
    if (!posted.has(sent.nonce)) {
      const wait = (openAt - Date.now()) / MS_PER_S;
      if (wait > 0) return { status: 429, headers: { 'retry-after': String(Math.ceil(wait)) }, body: JSON.stringify({ code: SLOWMODE_CODE, retry_after: wait }) };
      posted.set(sent.nonce, sent.content);
      openAt = Date.now() + slowS * MS_PER_S;
      if (lost) {
        lost = false;
        throw new Error('TypeError: Failed to fetch');
      }
    }
    return { status: 200, headers: {}, body: JSON.stringify({ id: sent.nonce, content: posted.get(sent.nonce) }) };
  });
  const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
  const api = new DiscordApi(() => page as never, capture as never, async () => ({ apiMs: 0, mediaMs: 0, jitter: 0 }));
  const box = createOutbox<string>({
    send: (m) => sendOwnerMessage(api.prompt, m),
    prepare: async (_c, files) => files, upload: async () => [], uploadGone: () => false,
    windowPassed: (e) => (e as Error).message === POST_WINDOW_PASSED, errorText: (e) => (e as Error).message, unreachable: () => false,
    restore: () => true, save: () => undefined, now: Date.now, unlocked: () => true, locked: () => false,
  });
  const write = (text: string): void => {
    const message: OwnerSend = { channelId: CHANNEL, text, replyTo: null, files: [], stickerId: null, gif: null, nonce: String(nonce++), accountId: ACCOUNT };
    box.enqueue({ channelId: CHANNEL, label: text, message, files: [], mentions: {}, draft: text });
  };
  return {
    /** The next post applies, but its answer never comes. */
    loseAnswer: () => (lost = true),
    slow: (s: number) => { slowS = s; openAt = Date.now() + s * MS_PER_S; },
    api, answers, box, write, head: () => box.outgoing(CHANNEL)[0], posted: () => [...posted.values()],
  };
}

describe('a send in slowmode', () => {
  it('says at once how long Discord asks to wait, and posts nothing after the owner discards it', async () => {
    const s = setup(60);
    s.write('regret');
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    expect(s.head()).toMatchObject({ status: 'failed', error: 'Discord asks to wait 60 s first.' });
    s.box.discardSend(CHANNEL, s.head()!.id);
    await vi.advanceTimersByTimeAsync(10 * MS_PER_MIN);
    expect(s.posted()).toEqual([]);
  });

  it('posts only the corrected text after the owner edits it', async () => {
    const s = setup(60);
    s.write('the prcie is 5');
    await vi.advanceTimersByTimeAsync(SEND_BASE_TIMEOUT_MS);
    s.box.editSend(CHANNEL, s.head()!.id);
    s.write('the price is 5');
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    s.box.retrySend(CHANNEL, s.head()!.id);
    await vi.advanceTimersByTimeAsync(10 * MS_PER_MIN);
    expect(s.posted()).toEqual(['the price is 5']);
  });

  it('still waits out a slowmode shorter than the send itself may take', async () => {
    const s = setup(10);
    s.write('short');
    await vi.advanceTimersByTimeAsync(SEND_BASE_TIMEOUT_MS);
    expect(s.posted()).toEqual(['short']);
    expect(s.head()).toBeUndefined();
  });

  it('names the wait at once when an automatic post already waits for the channel', async () => {
    const s = setup(60);
    const automatic = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'digest', nonce: '1' });
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    s.write('hello');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.head()).toMatchObject({ status: 'failed', error: 'Discord asks to wait 59 s first.' });
    await vi.advanceTimersByTimeAsync(10 * MS_PER_MIN);
    await automatic;
    expect(s.posted()).toEqual(['digest']);
  });

  it('names a wait that began while it queued, before its window gives up', async () => {
    const s = setup(60);
    const automatic = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'digest', nonce: '1' });
    s.write('hello');
    await vi.advanceTimersByTimeAsync(SEND_BASE_TIMEOUT_MS - 1);
    expect(s.head()).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Discord asks to wait \d+ s first\.$/) });
    await vi.advanceTimersByTimeAsync(10 * MS_PER_MIN);
    await automatic;
    expect(s.posted()).toEqual(['digest']);
  });

  it("doesn't claim a retry's message wasn't sent: its first try may have posted before the answer was lost", async () => {
    const s = setup(0);
    s.loseAnswer();
    s.write('posted once');
    await vi.advanceTimersByTimeAsync(SEND_BASE_TIMEOUT_MS);
    expect(s.posted()).toEqual(['posted once']);
    s.slow(60);
    const automatic = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'digest', nonce: '1' });
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    s.box.retrySend(CHANNEL, s.head()!.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.head()).toMatchObject({ status: 'failed', error: 'Discord asks to wait 59 s first.' });
    await vi.advanceTimersByTimeAsync(10 * MS_PER_MIN);
    await automatic;
    expect(s.posted()).toEqual(['posted once', 'digest']);
  });

  it('reports a post that went out in time by its answer, however late', async () => {
    const s = setup(0);
    s.answers.push({ status: 200, headers: {}, body: '{"id":"9"}', afterMs: 2 * SEND_BASE_TIMEOUT_MS });
    const send = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'slow', nonce: '1' }, { answerBy: Date.now() + SEND_BASE_TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(2 * SEND_BASE_TIMEOUT_MS);
    expect(await send).toEqual({ id: '9' });
  });

  it('posts nothing when its turn comes in the moment it is given up', async () => {
    const GIVE_UP_MS = 25 * MS_PER_S;
    const s = setup(0);
    s.answers.push({ status: 200, headers: {}, body: '{}', afterMs: GIVE_UP_MS });
    const first = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'digest', nonce: '1' });
    const send = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'late', nonce: '2' }, { answerBy: Date.now() + GIVE_UP_MS }).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    await first;
    expect(await send).toBe('Discord took too long to answer.');
    expect(s.posted()).toEqual([]);
  });

  it('posts nothing when the check before it posts outlasts the wait', async () => {
    const s = setup(0);
    const send = s.api.prompt.post(`channels/${CHANNEL}/messages`, { content: 'late', nonce: '1' }, {
      answerBy: Date.now() + SEND_BASE_TIMEOUT_MS,
      guard: () => new Promise((resolve) => setTimeout(resolve, 2 * SEND_BASE_TIMEOUT_MS)),
    }).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    expect(await send).toBe('Discord took too long to answer.');
    expect(s.posted()).toEqual([]);
  });

  it('waits it out for a sender that keeps waiting, as the Forward window does', async () => {
    const s = setup(60);
    const source = { channelId: CHANNEL, messageId: '2000000000000000001', guildId: null };
    const forward = forwardAsOwner(s.api.prompt, { source, channelId: CHANNEL, nonce: '4000000000000000001' });
    const note = sendOwnerMessage(s.api.prompt, { channelId: CHANNEL, text: 'note', replyTo: null, files: [], stickerId: null, gif: null, nonce: '4000000000000000002' });
    await vi.advanceTimersByTimeAsync(3 * MS_PER_MIN);
    await Promise.all([forward, note]);
    expect(s.posted()).toEqual(['', 'note']);
  });
});
