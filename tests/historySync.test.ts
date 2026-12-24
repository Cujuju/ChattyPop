import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeArchiveSettings } from '@shared/archiveSettings';
import { sleep } from '@shared/async';
import { HISTORY_PAGE_SIZE, estimateBackfillPages } from '@shared/backfillProgress';
import { DM_CHANNEL_TYPE, FORUM_CHANNEL_TYPE, snowflakeFromMs } from '@shared/discord';
import { MS_PER_DAY, MS_PER_MIN } from '@shared/units';
import { rawMessage } from './helpers';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }));
const { CHANNEL, FIRST_PAGE, HISTORY_MESSAGES, NOW, OTHER, OTHER_THREAD, SELF, THREAD, daily, harness } = await import('./syncHarness');
const { deepenedChannels } = await import('../src/main/sync/depthChange');
const { DiscordNoAnswerError } = await import('../src/main/discord/api');

afterEach(() => vi.restoreAllMocks());
describe('history depth through sync', () => {
  it('extends a bounded channel to its first message on its next sync, and shallower choices keep it all', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    const native = Array.from({ length: HISTORY_MESSAGES }, (_, i) => rawMessage(CHANNEL, NOW - (i + 1) * MS_PER_DAY, `message ${i}`));
    h.messages.set(CHANNEL, native);
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE, backfillComplete: false });
    h.choose(CHANNEL, 'complete');
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES, oldestId: native.at(-1)!.id, backfillComplete: true });
    h.choose(CHANNEL, { sinceMs: NOW });
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES, oldestId: native.at(-1)!.id, backfillComplete: true });
    h.choose(CHANNEL, 'complete');
    const beforeRequests = h.requests.filter((r) => r.query['before']).length;
    await h.run();
    expect(h.requests.filter((r) => r.query['before'])).toHaveLength(beforeRequests);
  });

  it('no earlier history stores the latest page only, then catches messages after the fixed time', async () => {
    const h = harness({ sinceMs: NOW });
    const native = Array.from({ length: HISTORY_MESSAGES }, (_, i) => rawMessage(CHANNEL, NOW - (i + 1) * MS_PER_DAY, `message ${i}`));
    h.messages.set(CHANNEL, native);
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE, backfillComplete: false });
    expect(h.requests.filter((r) => r.query['before'])).toEqual([]);
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 10 * MS_PER_DAY);
    native.push(rawMessage(CHANNEL, NOW + MS_PER_MIN, 'after the choice'));
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE + 1, backfillComplete: false });
    expect(h.requests.filter((r) => r.query['before'])).toEqual([]);
    h.choose(CHANNEL, 'complete');
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES + 1, backfillComplete: true });
  });

  it('a DM uses its own history choice and still extends later', async () => {
    const h = harness({ sinceMs: NOW });
    h.archive.upsertPrivateChannel(SELF, { id: CHANNEL, type: DM_CHANNEL_TYPE, recipients: [{ id: OTHER, username: 'friend' }] }, true);
    h.archive.setOptIn(CHANNEL, true);
    h.messages.set(CHANNEL, Array.from({ length: HISTORY_MESSAGES }, (_, i) => rawMessage(CHANNEL, NOW - (i + 1) * MS_PER_DAY, `message ${i}`)));
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: FIRST_PAGE, backfillComplete: false });
    h.choose(CHANNEL, 'complete');
    await h.run();
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES, backfillComplete: true });
  });

  it.each([0, FORUM_CHANNEL_TYPE])('discovers and fully backfills threads with their parent choice (kind %i)', async (kind) => {
    const h = harness('complete');
    h.archive.upsertChannels('g1', [{ id: CHANNEL, name: 'parent', type: kind }]);
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'old thread', type: 11, last_message_id: snowflakeFromMs(NOW - 2 * MS_PER_DAY) }]);
    h.messages.set(THREAD, Array.from({ length: HISTORY_MESSAGES }, (_, i) => rawMessage(THREAD, NOW - (i + 2) * MS_PER_DAY, `message ${i}`)));
    h.threads.set(OTHER, [{ id: OTHER_THREAD, parent_id: OTHER, name: 'outside default', type: 11, last_message_id: snowflakeFromMs(NOW - 2 * MS_PER_DAY) }]);
    await h.run();
    await h.run(OTHER);
    expect(h.archive.syncState(THREAD)).toMatchObject({ count: HISTORY_MESSAGES, backfillComplete: true });
    expect(h.archive.channelInfo(OTHER_THREAD)).toBeNull();
  });

  it('a fixed-time parent still discovers later thread activity when now has moved on', async () => {
    const h = harness({ sinceMs: NOW });
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 10 * MS_PER_DAY);
    const later = NOW + MS_PER_MIN;
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'later', type: 11, last_message_id: snowflakeFromMs(later) }]);
    h.messages.set(THREAD, [rawMessage(THREAD, later, 'later activity')]);
    await h.run();
    expect(h.archive.syncState(THREAD)).toMatchObject({ count: 1, backfillComplete: true });
  });
});

describe('history asked for past the depth setting', () => {
  it('fetches back to the time, answers when it is reached and leaves the setting alone', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    const before = h.settings();
    expect(await h.sync.historyTo([CHANNEL], NOW - 80 * MS_PER_DAY)).toEqual([{ channelId: CHANNEL, outcome: 'reached' }]);
    // Whole pages: the second one ends past the time asked for.
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: 2 * HISTORY_PAGE_SIZE, backfillComplete: false });
    expect(h.settings()).toBe(before);
    const older = h.requests.filter((r) => r.query['before']).length;
    await h.run();
    expect(h.requests.filter((r) => r.query['before'])).toHaveLength(older);
  });

  it("covers the channel's threads, those the setting calls done too, before it answers", async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.archive.upsertChannels('g1', [{ id: CHANNEL, name: 'parent', type: 0 }]);
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'thread', type: 11, last_message_id: snowflakeFromMs(NOW - 2 * MS_PER_DAY) }]);
    h.messages.set(THREAD, daily(THREAD, 2));
    await h.run();
    expect(h.archive.syncState(THREAD)).toMatchObject({ count: FIRST_PAGE });
    expect(await h.sync.historyTo([CHANNEL], NOW - 100 * MS_PER_DAY)).toEqual([{ channelId: CHANNEL, outcome: 'reached' }]);
    expect(h.archive.syncState(THREAD)).toMatchObject({ count: 2 * HISTORY_PAGE_SIZE });
  });

  it('answers reached only after a sync runs, even when stored history already reaches the time', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    const since = NOW - 80 * MS_PER_DAY;
    expect(await h.sync.historyTo([CHANNEL], since)).toEqual([{ channelId: CHANNEL, outcome: 'reached' }]);
    h.set({ syncEnabled: false });
    expect(await h.sync.historyTo([CHANNEL], since)).toEqual([{ channelId: CHANNEL, outcome: 'stopped' }]);
    h.set({ syncEnabled: true });
    const sent = h.requests.length;
    expect(await h.sync.historyTo([CHANNEL], since)).toEqual([{ channelId: CHANNEL, outcome: 'reached' }]);
    expect(h.requests.length).toBeGreaterThan(sent);
  });

  it('answers stopped when sync is paused or dropped, and failed with the reason when a request fails', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    h.set({ syncEnabled: false });
    expect(await h.sync.historyTo([CHANNEL], NOW - 80 * MS_PER_DAY)).toEqual([{ channelId: CHANNEL, outcome: 'stopped' }]);
    h.set({ syncEnabled: true });
    h.discord.failure = 'Discord said no';
    expect(await h.sync.historyTo([CHANNEL, CHANNEL], NOW - 80 * MS_PER_DAY)).toEqual([{ channelId: CHANNEL, outcome: 'failed', message: 'Discord said no' }]);
    h.discord.failure = null;
    const waiting = h.sync.historyTo([CHANNEL, OTHER], NOW - 80 * MS_PER_DAY);
    h.sync.halt();
    expect((await waiting).map((r) => r.outcome)).toEqual(['stopped', 'stopped']);
    expect(await h.sync.historyTo([CHANNEL], NOW)).toEqual([{ channelId: CHANNEL, outcome: 'stopped' }]);
  });

  it("answers a forum stopped when sync is paused, and any parent failed when its threads can't be listed", async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.archive.upsertChannels('g1', [{ id: CHANNEL, name: 'forum', type: FORUM_CHANNEL_TYPE }, { id: OTHER, name: 'text', type: 0 }]);
    h.set({ syncEnabled: false });
    expect(await h.sync.historyTo([CHANNEL], NOW - 80 * MS_PER_DAY)).toEqual([{ channelId: CHANNEL, outcome: 'stopped' }]);
    h.set({ syncEnabled: true });
    h.discord.threadFailure = 'Missing Access';
    const failed = (channelId: string) => ({ channelId, outcome: 'failed', message: "Its threads couldn't be listed: Missing Access" });
    expect(await h.sync.historyTo([CHANNEL, OTHER], NOW - 80 * MS_PER_DAY)).toEqual([failed(CHANNEL), failed(OTHER)]);
  });

  it("deepens a thread's own shallower wait to its parent's time", async () => {
    const h = harness({ unit: 'days', amount: 3 });
    h.archive.upsertChannels('g1', [{ id: CHANNEL, name: 'parent', type: 0 }]);
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'thread', type: 11, last_message_id: snowflakeFromMs(NOW - 2 * MS_PER_DAY) }]);
    h.messages.set(THREAD, daily(THREAD, 2));
    await h.run();
    const waits = await Promise.all([h.sync.historyTo([CHANNEL], NOW - 100 * MS_PER_DAY), h.sync.historyTo([THREAD], NOW - 3 * MS_PER_DAY)]);
    expect(waits.flat().map((r) => r.outcome)).toEqual(['reached', 'reached']);
    expect(h.archive.syncState(THREAD)).toMatchObject({ count: 2 * HISTORY_PAGE_SIZE });
  });

  it('fetches every message of the millisecond it is asked back to', async () => {
    const h = harness({ unit: 'days', amount: 3 });
    const START = NOW - 60 * MS_PER_DAY;
    const boundary = [rawMessage(CHANNEL, START, 'later in the start', { id: snowflakeFromMs(START, 1) }), rawMessage(CHANNEL, START, 'first in the start')];
    // A page of newer messages that ends with the later of the two.
    h.messages.set(CHANNEL, [...daily(CHANNEL).slice(0, HISTORY_PAGE_SIZE - 1), ...boundary, ...daily(CHANNEL, 61)]);
    expect(await h.sync.historyTo([CHANNEL], START)).toEqual([{ channelId: CHANNEL, outcome: 'reached' }]);
    expect(h.archive.syncState(CHANNEL).count).toBeGreaterThan(HISTORY_PAGE_SIZE);
  });
});

describe('older history while other channels have missed messages', () => {
  /** Long enough for sync, which the harness answers at once, to have asked for another page. */
  const NEXT_PAGE_MS = 50;
  afterEach(() => vi.useRealTimers());

  /** CHANNEL was still backfilling when the app closed; it, its thread and OTHER each missed one message since. */
  async function restarted() {
    const h = harness({ unit: 'days', amount: 1 });
    h.messages.set(CHANNEL, daily(CHANNEL));
    await h.run();
    h.choose(CHANNEL, 'complete');
    for (const [i, id] of [CHANNEL, OTHER, THREAD].entries()) h.messages.set(id, [rawMessage(id, NOW - i * MS_PER_MIN, 'missed'), ...(h.messages.get(id) ?? [])]);
    h.threads.set(CHANNEL, [{ id: THREAD, parent_id: CHANNEL, name: 'thread', type: 11, last_message_id: h.messages.get(THREAD)![0]!.id }]);
    h.requests.length = 0;
    return h;
  }
  type Harness = Awaited<ReturnType<typeof restarted>>;
  const older = (h: Harness) => h.requests.filter((r) => r.query['before']);
  /** Runs `then` as the first older page is asked for. */
  const duringBackfill = (h: Harness, then: () => void) => {
    h.discord.inFlight = (_path, query) => {
      if (!query['before']) return;
      h.discord.inFlight = null;
      then();
    };
  };
  const syncAll = async (h: Harness) => {
    const done = h.settled();
    await h.sync.syncAll();
    await done;
  };
  const complete = (h: Harness) => h.archive.syncState(CHANNEL).backfillComplete;

  it('waits until every channel and thread has caught up, then is fetched whole', async () => {
    const h = await restarted();
    await syncAll(h);
    const firstOlder = h.requests.findIndex((r) => r.query['before']);
    expect(new Set(h.requests.slice(0, firstOlder).map((r) => r.path))).toEqual(new Set([CHANNEL, OTHER, THREAD].map((id) => `channels/${id}/messages`).concat([CHANNEL, OTHER].map((id) => `channels/${id}/threads/search`))));
    expect(h.requests.slice(firstOlder)).toEqual(older(h));
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES + 1, backfillComplete: true });
    expect(new Set(older(h).map((r) => r.query['before'])).size).toBe(older(h).length);
  });

  it('lets a channel queued meanwhile go after the page under way, and then goes on where it was', async () => {
    const h = await restarted();
    duringBackfill(h, () => h.sync.enqueue(OTHER));
    const done = h.settled();
    h.sync.enqueue(CHANNEL);
    await done;
    const after = h.requests.slice(h.requests.findIndex((r) => r.query['before']) + 1);
    expect(after[0]!.path).toBe(`channels/${OTHER}/messages`);
    expect(new Set(older(h).map((r) => r.query['before'])).size).toBe(older(h).length);
    expect(complete(h)).toBe(true);
  });

  it('lets a channel the connection failed go again as soon as its wait ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await restarted();
    h.discord.inFlight = (path) => {
      if (!path.includes(OTHER)) return;
      duringBackfill(h, () => vi.advanceTimersByTime(MS_PER_MIN));
      throw new DiscordNoAnswerError('TypeError: Failed to fetch');
    };
    await syncAll(h);
    expect(h.archive.syncState(OTHER).count).toBe(1);
    expect(h.requests.at(-1)!.query['before']).toBeDefined();
  });

  it('is still fetched when the re-check before it is refused, and the sync ends with that failure', async () => {
    const h = await restarted();
    h.set({ reverifyChannelIds: [CHANNEL] });
    h.discord.inFlight = (path, query) => {
      if (path !== `channels/${CHANNEL}/messages` || query['after'] || query['before']) return;
      h.discord.inFlight = null;
      throw new Error('Discord 500');
    };
    await syncAll(h);
    expect(h.archive.syncState(CHANNEL)).toMatchObject({ count: HISTORY_MESSAGES + 1, backfillComplete: true });
    expect(h.phases(CHANNEL).at(-1)).toBe('error');
  });

  it('shows a channel as backfilling, not catching up, while it waits for the others', async () => {
    const h = await restarted();
    let waiting: string | undefined;
    h.discord.inFlight = (path) => {
      if (path.includes(OTHER)) waiting ??= h.phases(CHANNEL).at(-1);
    };
    await syncAll(h);
    expect(waiting).toBe('backfill');
  });

  it('stops at the next page when sync is paused, and goes on once it is turned back on', async () => {
    const h = await restarted();
    duringBackfill(h, () => h.set({ syncEnabled: false }));
    await syncAll(h);
    expect(older(h)).toHaveLength(1);
    expect(complete(h)).toBe(false);
    h.set({ syncEnabled: true });
    const done = h.settled();
    h.sync.resume();
    await done;
    expect(complete(h)).toBe(true);
  });

  it('asks for nothing more once sync has stopped for good', async () => {
    const h = await restarted();
    duringBackfill(h, () => h.sync.halt());
    await h.sync.syncAll();
    await vi.waitUntil(() => older(h).length > 0);
    await sleep(NEXT_PAGE_MS);
    expect(older(h)).toHaveLength(1);
  });
});

describe('a changed depth setting', () => {
  it('names the channels it deepens, by their own choice or the default', () => {
    const base = normalizeArchiveSettings({ backfillHistory: { unit: 'days', amount: 30 }, channelBackfillHistory: { [CHANNEL]: { unit: 'days', amount: 7 } } });
    const ids = [CHANNEL, OTHER];
    const own = normalizeArchiveSettings({ ...base, channelBackfillHistory: { [CHANNEL]: 'complete' } });
    expect(deepenedChannels(base, own, ids, NOW)).toEqual([CHANNEL]);
    expect(deepenedChannels(base, normalizeArchiveSettings({ ...base, backfillHistory: { unit: 'years', amount: 1 } }), ids, NOW)).toEqual([OTHER]);
    expect(deepenedChannels(own, base, ids, NOW)).toEqual([]);
    expect(deepenedChannels(base, normalizeArchiveSettings({ ...base, syncPace: 'normal' }), ids, NOW)).toEqual([]);
  });

  it('is costed from how busy the stored range is', () => {
    const CREATED = NOW - 1000 * MS_PER_DAY;
    // 100 messages over 10 days, 20 more days asked for: 200 messages.
    const stored = { count: 100, oldestMs: NOW - 10 * MS_PER_DAY, newestMs: NOW, backfillComplete: false };
    expect(estimateBackfillPages(stored, NOW - 30 * MS_PER_DAY, CREATED)).toBe(200 / HISTORY_PAGE_SIZE);
    expect(estimateBackfillPages(stored, NOW - 5 * MS_PER_DAY, CREATED)).toBe(0);
    expect(estimateBackfillPages({ ...stored, backfillComplete: true }, NOW - 30 * MS_PER_DAY, CREATED)).toBe(0);
    // A channel can't hold messages older than itself.
    expect(estimateBackfillPages(stored, NOW - 30 * MS_PER_DAY, NOW - 15 * MS_PER_DAY)).toBe(1);
    expect(estimateBackfillPages({ count: 0, oldestMs: null, newestMs: null, backfillComplete: false }, NOW - 30 * MS_PER_DAY, CREATED)).toBeNull();
    expect(estimateBackfillPages({ ...stored, count: 1, oldestMs: NOW }, NOW - 30 * MS_PER_DAY, CREATED)).toBeNull();
  });
});
