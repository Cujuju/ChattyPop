import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORUM_CHANNEL_TYPE, type RawMessage } from '@shared/discord';
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MIN, MS_PER_S } from '@shared/units';
import { ARRIVAL } from '../src/core/arrival';
import { discordPage, rawMessage } from './helpers';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }));
const { CHANNEL, FIRST_PAGE, HISTORY_MESSAGES, NOW, OTHER, THREAD, daily, harness } = await import('./syncHarness');
const { DiscordApi, DiscordNoAnswerError } = await import('../src/main/discord/api');
const { followArchiveChanges } = await import('../src/main/sync/depthChange');
type SyncHarness = import('./syncHarness').SyncHarness;

afterEach(() => vi.restoreAllMocks());

describe('a channel no longer archived while its page is fetched', () => {
  it('stores nothing and moves no cursor, so archiving it again fetches that page', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    h.discord.inFlight = () => h.archive.setOptIn(CHANNEL, false);
    await h.run();
    h.discord.inFlight = null;
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: 0, oldestId: null, newestId: null, backfillComplete: false });
    h.archive.setOptIn(CHANNEL, true);
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE });
  });
});

describe('the startup re-check', () => {
  /** Days re-checked: the messages below are inside, ANCIENT outside. */
  const REVERIFY_DAYS = 7;
  const NEWEST = rawMessage(CHANNEL, NOW - MS_PER_MIN, 'newest');
  const OLDER = rawMessage(CHANNEL, NOW - 2 * MS_PER_MIN, 'older');
  const ANCIENT = rawMessage(CHANNEL, NOW - 4 * REVERIFY_DAYS * MS_PER_DAY, 'before the window');
  /** Archives the three, leaves `remaining` on Discord, re-checks at the next start (`during` its requests): which three are now deleted. */
  async function recheck(h: SyncHarness, remaining: RawMessage[], during: SyncHarness['discord']['inFlight'] = null): Promise<boolean[]> {
    h.messages.set(CHANNEL, [NEWEST, OLDER, ANCIENT]);
    await h.run();
    h.discord.inFlight = during;
    h.messages.set(CHANNEL, remaining);
    h.set({ reverifyChannelIds: [CHANNEL], reverifyDays: REVERIFY_DAYS });
    const done = h.settled();
    await h.sync.syncAll();
    await done;
    const deletedAt = h.db.prepare('SELECT deleted_at AS at FROM messages WHERE id = ?');
    return [NEWEST, OLDER, ANCIENT].map((m) => (deletedAt.get(m.id) as { at: number | null }).at !== null);
  }

  it('marks the newest message deleted while closed, but not one that arrives during the scan', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    const live = rawMessage(CHANNEL, NOW, 'sent during the scan');
    // The scan's first request: the channel's messages, neither after nor before.
    const arrives = (path: string, query: Record<string, unknown>): void => {
      if (path === `channels/${CHANNEL}/messages` && !query['after'] && !query['before']) h.archive.ingestMessages([live], ARRIVAL.gateway);
    };
    expect(await recheck(h, [OLDER, ANCIENT], arrives)).toEqual([true, false, false]);
    expect(h.db.prepare('SELECT deleted_at AS at FROM messages WHERE id = ?').get(live.id)).toEqual({ at: null });
  });

  it('marks the whole window deleted once the channel is empty', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    expect(await recheck(h, [])).toEqual([true, true, false]);
  });
});

describe('a new gateway session', () => {
  it('catches up what was sent while none was connected, for the same account too', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    let done = h.settled();
    await h.sync.syncAll();
    await h.sync.sessionReady();
    await done;
    // The gateway drops without a resume; this is posted before the next READY.
    const missed = rawMessage(CHANNEL, NOW, 'sent during the gap');
    h.messages.get(CHANNEL)!.unshift(missed);
    done = h.settled();
    await h.sync.sessionReady();
    await done;
    expect(h.db.prepare('SELECT 1 AS stored FROM messages WHERE id = ?').get(missed.id)).toEqual({ stored: 1 });
  });
});

describe('a connection that drops while channels sync', () => {
  const REVERIFY_DAYS = 7;
  /** One recent message; the time makes its id, so each channel needs its own. */
  const missed = (channelId: string) => [rawMessage(channelId, NOW - [CHANNEL, OTHER, THREAD].indexOf(channelId) * MS_PER_MIN, 'missed')];
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  /** Requests `lost` picks (all by default) get no answer until `restore` runs. */
  const drop = (h: SyncHarness, lost: (path: string, nth: number) => boolean = () => true) => {
    let tried = 0;
    h.discord.inFlight = (path) => {
      if (lost(path, ++tried)) throw new DiscordNoAnswerError('TypeError: Failed to fetch');
    };
    return { restore: () => (h.discord.inFlight = null), tried: () => tried };
  };
  const drained = async (h: SyncHarness, ...ids: string[]): Promise<void> => {
    const done = h.settled();
    ids.forEach((id) => h.sync.enqueue(id));
    await done;
  };
  const count = (h: SyncHarness, id: string): number => h.archive.syncState(id).count;
  const STEP_MS = 5 * MS_PER_S;
  /** Passes `ms` in steps, waiting for the syncs each starts; returns the seconds after which `made` had grown. */
  const pass = async (h: SyncHarness, ms: number, made: () => number, between: () => Promise<void> = async () => undefined): Promise<number[]> => {
    const at: number[] = [];
    for (let t = STEP_MS; t <= ms; t += STEP_MS) {
      const before = made();
      await between();
      const waiting = vi.getTimerCount() > 0;
      const settled = h.settled();
      await vi.advanceTimersByTimeAsync(STEP_MS);
      if (waiting && vi.getTimerCount() === 0) await settled; // the wait ended and its syncs run
      if (made() > before) at.push(t / MS_PER_S);
    }
    return at;
  };

  it('finishes the channels it cut off once Discord answers, trying ever less often until then', async () => {
    const h = harness('complete');
    h.messages.set(CHANNEL, daily(CHANNEL));
    h.messages.set(OTHER, missed(OTHER));
    const line = drop(h, (_path, nth) => nth > 1);
    await drained(h, CHANNEL, OTHER);
    // The wait doubles from five seconds to five minutes.
    expect(await pass(h, 16 * MS_PER_MIN, line.tried)).toEqual([5, 15, 35, 75, 155, 315, 615, 915]);
    line.restore();
    await pass(h, 5 * MS_PER_MIN, line.tried);
    expect(count(h, CHANNEL)).toBe(HISTORY_MESSAGES);
    expect(count(h, OTHER)).toBe(1);
    expect(await pass(h, MS_PER_HOUR, () => h.requests.length)).toEqual([]);
  });

  it('starts at the shortest wait after an earlier retry became unnecessary', async () => {
    const h = harness('complete');
    const line = drop(h);
    await drained(h, CHANNEL);
    line.restore();
    await drained(h, CHANNEL);
    await vi.advanceTimersByTimeAsync(STEP_MS);
    const next = drop(h);
    await drained(h, CHANNEL);
    expect(await pass(h, STEP_MS, next.tried)).toEqual([STEP_MS / MS_PER_S]);
  });

  it("doesn't try again what Discord refused", async () => {
    const h = harness('complete');
    h.discord.failure = 'Discord 403';
    await drained(h, CHANNEL);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a wait as it is while other channels sync or fail', async () => {
    const h = harness('complete');
    let tries = 0;
    const loseChannel = (path: string): boolean => path.includes(CHANNEL) && ++tries > 0;
    drop(h);
    await drained(h, CHANNEL);
    for (let i = 0; i < 6; i++) await drained(h, OTHER);
    drop(h, loseChannel);
    await vi.advanceTimersByTimeAsync(3 * MS_PER_S);
    await drained(h, OTHER); // must not start CHANNEL's five seconds anew
    const settled = h.settled();
    await vi.advanceTimersByTimeAsync(2 * MS_PER_S);
    await settled;
    expect(tries).toBe(1);
  });

  it('keeps trying a channel while others sync', async () => {
    const h = harness('complete');
    let tries = 0;
    drop(h, (path) => path.includes(CHANNEL) && ++tries > 0);
    await drained(h, CHANNEL);
    await pass(h, MS_PER_MIN, () => tries, () => drained(h, OTHER));
    expect(tries).toBeGreaterThan(5);
  });

  it('syncs the other channels and settles while one never answers', async () => {
    const h = harness('complete');
    h.messages.set(OTHER, missed(OTHER));
    drop(h, (path) => path.includes(CHANNEL));
    await drained(h, CHANNEL, OTHER);
    expect(count(h, OTHER)).toBe(1);
  });

  it('goes on at once when a new gateway session says Discord is back, also during a request that then fails', async () => {
    const h = harness('complete');
    const started = h.settled();
    await h.sync.syncAll();
    await started;
    h.messages.set(CHANNEL, missed(CHANNEL));
    h.messages.set(OTHER, missed(OTHER));
    const line = drop(h);
    await drained(h, CHANNEL, OTHER);
    await vi.advanceTimersByTimeAsync(MS_PER_HOUR);
    let back: Promise<void> | undefined;
    h.discord.inFlight = () => {
      if (back) return;
      back = h.sync.sessionReady();
      throw new DiscordNoAnswerError('TypeError: Failed to fetch');
    };
    // The next try is the one the session arrives in; nothing after it waits.
    await vi.advanceTimersByTimeAsync(5 * MS_PER_MIN);
    await back;
    await vi.waitUntil(() => count(h, CHANNEL) === 1 && count(h, OTHER) === 1, { timeout: MS_PER_S });
    line.restore();
    expect(await pass(h, MS_PER_MIN, () => h.requests.length)).toEqual([]);
  });

  it('waits only briefly again when a new gateway session gets no answer at first either', async () => {
    const h = harness('complete');
    const started = h.settled();
    await h.sync.syncAll();
    await started;
    const line = drop(h);
    await drained(h, CHANNEL);
    await pass(h, MS_PER_HOUR, line.tried);
    const settled = h.settled();
    await h.sync.sessionReady();
    await settled;
    expect((await pass(h, MS_PER_MIN, line.tried))[0]).toBe(5);
  });

  it('answers a wait for history with the failure instead of holding it through the outage', async () => {
    const h = harness('complete');
    h.messages.set(CHANNEL, daily(CHANNEL));
    const line = drop(h);
    expect(await h.sync.historyTo([CHANNEL], NOW - 80 * MS_PER_DAY)).toMatchObject([{ channelId: CHANNEL, outcome: 'failed' }]);
    line.restore();
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    await vi.waitUntil(() => h.archive.syncState(CHANNEL).backfillComplete);
  });

  it('lists the threads again when that was the part cut off', async () => {
    const h = harness('complete');
    h.messages.set(CHANNEL, missed(CHANNEL));
    h.messages.set(THREAD, missed(THREAD));
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'thread', type: 11, last_message_id: h.messages.get(THREAD)![0]!.id }]);
    const line = drop(h, (path) => path.endsWith('/threads/search'));
    await drained(h, CHANNEL);
    line.restore();
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    await vi.waitUntil(() => count(h, THREAD) === 1);
  });

  it('syncs the threads it had listed when the rest of the listing is cut off', async () => {
    const h = harness('complete');
    h.messages.set(THREAD, missed(THREAD));
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'thread', type: 11, last_message_id: h.messages.get(THREAD)![0]!.id }]);
    h.discord.inFlight = (path, query) => {
      if (path.endsWith('/threads/search') && query['archived'] === 'true') throw new DiscordNoAnswerError('TypeError: Failed to fetch');
    };
    await drained(h, CHANNEL);
    expect(count(h, THREAD)).toBe(1);
  });

  it('gives up a startup re-check Discord refused, and lists the threads in the same sync', async () => {
    const h = harness('complete');
    h.messages.set(CHANNEL, missed(CHANNEL));
    await h.run();
    h.set({ reverifyChannelIds: [CHANNEL], reverifyDays: REVERIFY_DAYS });
    const listed = () => h.requests.filter((q) => q.path === `channels/${CHANNEL}/threads/search`).length;
    const initial = listed();
    let rechecks = 0;
    h.discord.inFlight = (path, query) => {
      if (!path.endsWith('/messages') || query['after']) return;
      rechecks++;
      throw new Error('Discord 500');
    };
    const done = h.settled();
    await h.sync.syncAll();
    await done;
    expect(rechecks).toBe(2); // CHANNEL's re-check, and OTHER's first page
    expect(listed()).toBeGreaterThan(initial);
    const before = listed();
    await drained(h, CHANNEL);
    expect(rechecks).toBe(2);
    expect(listed()).toBeGreaterThan(before);
  });

  it('runs the startup re-check again when it was the part cut off', async () => {
    const h = harness('complete');
    const deleted = missed(CHANNEL)[0]!;
    h.messages.set(CHANNEL, [deleted]);
    await h.run();
    h.messages.set(CHANNEL, []);
    h.set({ reverifyChannelIds: [CHANNEL], reverifyDays: REVERIFY_DAYS });
    // The catch-up page is answered; the re-check's first page isn't.
    const line = drop(h, (_path, nth) => nth > 1);
    const done = h.settled();
    h.sync.enqueue(CHANNEL);
    await h.sync.syncAll();
    await done;
    line.restore();
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    const gone = h.db.prepare('SELECT deleted_at IS NOT NULL FROM messages WHERE id = ?').pluck();
    await vi.waitUntil(() => gone.get(deleted.id) === 1);
  });

  it('tries nothing more once sync has stopped for good', async () => {
    const h = harness('complete');
    const line = drop(h);
    await drained(h, CHANNEL);
    h.sync.halt();
    expect(vi.getTimerCount()).toBe(0);
    expect(line.tried()).toBe(1);
  });

  it('is told apart from an answer Discord gave', async () => {
    const page = discordPage(async () => { throw new Error('TypeError: Failed to fetch'); });
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const api = new DiscordApi(() => page as never, capture as never, async () => ({ apiMs: 0, mediaMs: 0, jitter: 0 }));
    await expect(api.prompt.get('users/@me')).rejects.toThrow(DiscordNoAnswerError);
  });
});

describe("a forum's history wait", () => {
  const SINCE = NOW - 80 * MS_PER_DAY;
  const forum = () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.archive.upsertChannels('g1', [{ id: CHANNEL, name: 'forum', type: FORUM_CHANNEL_TYPE }]);
    return h;
  };

  it("fails when archived posts can't be listed after open ones were", async () => {
    const h = forum();
    h.discord.inFlight = (path, query) => {
      if (path.endsWith('/threads/search') && query['archived'] === 'true') throw new Error('Missing Access');
    };
    expect(await h.sync.historyTo([CHANNEL], SINCE)).toEqual([{ channelId: CHANNEL, outcome: 'failed', message: "Its threads couldn't be listed: Missing Access" }]);
    expect(h.requests.filter((r) => r.path.endsWith('/threads/search'))).toHaveLength(1);
  });

  it('stops when the forum is no longer archived while its posts are listed', async () => {
    const h = forum();
    h.discord.inFlight = () => h.archive.setOptIn(CHANNEL, false);
    expect(await h.sync.historyTo([CHANNEL], SINCE)).toEqual([{ channelId: CHANNEL, outcome: 'stopped' }]);
  });
});

describe('sync turned back on', () => {
  it('fetches the channels a pause skipped, without waiting for another trigger', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    followArchiveChanges(h.core as never, h.sync);
    h.set({ syncEnabled: false });
    await h.run();
    expect(h.requests).toEqual([]);
    const done = h.settled();
    h.set({ syncEnabled: true });
    await done;
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE });
  });

  it('keeps a channel whose pause check read the setting just before sync was turned on', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    followArchiveChanges(h.core as never, h.sync);
    h.set({ syncEnabled: false });
    const call = h.core.call;
    h.core.call = async (method, ...params) => {
      const answer = await call(method, ...params);
      // The pause check's read of the settings comes back (paused) after sync was turned on.
      if (method === 'getSetting') {
        h.core.call = call;
        h.set({ syncEnabled: true });
      }
      return answer;
    };
    const done = h.settled();
    h.sync.enqueue(CHANNEL);
    await done;
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE });
  });
});
