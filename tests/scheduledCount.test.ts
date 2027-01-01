// The scheduled count follows Discord's list: a message leaves it once sent, although Discord sends no event for that.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppEvent } from '@shared/contract';
import type { ScheduledMessage } from '@shared/scheduledMessages';
import { MS_PER_HOUR, MS_PER_MIN } from '@shared/units';

// Uses Solid's browser runtime so effects run as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);

const env = vi.hoisted(() => ({
  /** Discord's list, and what one read of it answers. */
  listed: [] as unknown[],
  read: vi.fn(async (): Promise<unknown[]> => []),
  emit: (_e: unknown): void => undefined,
}));
vi.mock('@/api', () => ({ api: {
  discord: {
    scheduledAvailability: async () => ({ enabled: true, limit: 10 }),
    scheduledMessages: env.read,
    cancelScheduled: async () => undefined,
  },
} }));
vi.mock('../src/renderer/src/state/events', () => ({ onAppEvent: (_type: string, fn: () => void) => { env.emit = fn; return () => undefined; } }));
vi.mock('@/ui/idbStore', () => ({ idbEntries: async () => [], idbSet: () => undefined, whenWritten: async () => undefined }));
// The parts that write and send a draft; this file only reads the list.
for (const part of ['composer', 'drafts', 'outbox', 'ownMessages', 'posting', 'reply', 'uploadPrep']) vi.doMock(`../src/renderer/src/state/${part}`, () => ({
  outgoingText: () => '', snapshotDraft: () => null, takeDraft: () => undefined, uploadFiles: async () => [], selfId: () => null, postingUnlocked: () => true,
  cancelReply: () => undefined, replyPing: () => true, replyTarget: () => null, prepareFiles: async () => [],
}));

// A renderer module: imported by path so the node type-check doesn't follow it.
const statePath = '../src/renderer/src/state/scheduledMessages';
interface Store {
  loadScheduledAvailability(channelId: string): Promise<void>;
  scheduledForChannel(channelId: string): ScheduledMessage[];
  removeScheduledMessage(id: string): Promise<void>;
}
let store: Store;

const CHANNEL = '200000000000000001';
/** Longer than the store waits after a send time, clock tick included. */
const SENT_CHECK_MS = MS_PER_MIN;
const scheduled = (id: string, inMs: number, state = 0): ScheduledMessage => ({
  user_id: 'U', scheduled_message_id: id, send_at_timestamp: new Date(Date.now() + inMs).toISOString(), state,
  create_args: { channel_id: CHANNEL, content: id, flags: 0, type: 0 },
});
const counted = (): string[] => store.scheduledForChannel(CHANNEL).map((m) => m.scheduled_message_id);
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  env.read.mockReset().mockImplementation(async () => env.listed);
  env.listed = [scheduled('soon', MS_PER_HOUR), scheduled('later', 3 * MS_PER_HOUR)];
  store = (await import(statePath)) as Store;
  await store.loadScheduledAvailability(CHANNEL);
  await pass(0);
  expect(counted()).toEqual(['soon', 'later']);
});
afterEach(() => vi.useRealTimers());

it('drops each message from the count once Discord has sent it, with one read per send', async () => {
  await pass(MS_PER_HOUR - MS_PER_MIN);
  expect(env.read).toHaveBeenCalledTimes(1);
  env.listed = env.listed.slice(1);
  await pass(MS_PER_MIN + SENT_CHECK_MS);
  expect(counted()).toEqual(['later']);
  env.listed = [];
  await pass(2 * MS_PER_HOUR);
  expect(counted()).toEqual([]);
  await pass(24 * MS_PER_HOUR);
  expect(env.read).toHaveBeenCalledTimes(3);
});

it('notices sends that passed while the computer slept', async () => {
  env.listed = [];
  vi.setSystemTime(Date.now() + 8 * MS_PER_HOUR); // Timers stood still.
  await pass(SENT_CHECK_MS);
  expect(counted()).toEqual([]);
});

it('asks again within a minute or so when the first read after waking fails', async () => {
  env.listed = [scheduled('overnight', -8 * MS_PER_HOUR), scheduled('morning', -6 * MS_PER_HOUR)];
  await store.removeScheduledMessage('later'); // Nothing of the old list is due.
  await store.removeScheduledMessage('soon');
  env.emit({ type: 'self-changed', userId: 'V' } satisfies AppEvent);
  env.read.mockImplementationOnce(async () => env.listed).mockRejectedValueOnce(new Error('offline'));
  await store.loadScheduledAvailability(CHANNEL);
  await pass(0);
  expect(counted()).toEqual(['overnight', 'morning']);
  env.listed = [];
  await pass(3 * MS_PER_MIN);
  expect(counted()).toEqual([]);
});

it('never asks for a message whose send time cannot be read', async () => {
  env.listed = [{ ...scheduled('odd', 0), send_at_timestamp: undefined }];
  env.emit({ type: 'self-changed', userId: 'V' } satisfies AppEvent);
  await store.loadScheduledAvailability(CHANNEL);
  await pass(MS_PER_HOUR);
  expect(counted()).toEqual(['odd']);
  expect(env.read).toHaveBeenCalledTimes(2);
});

it('keeps a message Discord failed to send in the count, and stops asking about it', async () => {
  const SEND_FAILED = 5;
  env.listed = [{ ...(env.listed[0] as ScheduledMessage), state: SEND_FAILED }];
  await pass(MS_PER_HOUR + SENT_CHECK_MS);
  expect(counted()).toEqual(['soon']);
  await pass(24 * MS_PER_HOUR);
  expect(env.read).toHaveBeenCalledTimes(2);
});

it('asks ever less often while a due message stays listed or the read fails, then drops it', async () => {
  env.listed = [env.listed[0]];
  env.read.mockRejectedValueOnce(new Error('offline'));
  await pass(24 * MS_PER_HOUR);
  /** Doubling from 30 s to a day takes 12 steps: 30 s × 2^12 is 34 h. */
  const DAY_OF_DOUBLING = 12;
  expect(env.read.mock.calls.length).toBeGreaterThan(5);
  expect(env.read.mock.calls.length).toBeLessThanOrEqual(1 + DAY_OF_DOUBLING);
  env.listed = [];
  await pass(24 * MS_PER_HOUR);
  expect(counted()).toEqual([]);
});

it('asks nothing for a message removed here, nor for another account', async () => {
  await store.removeScheduledMessage('soon');
  await pass(2 * MS_PER_HOUR);
  expect(env.read).toHaveBeenCalledTimes(1);
  env.listed = [];
  env.emit({ type: 'self-changed', userId: 'V' } satisfies AppEvent);
  await pass(0);
  expect(env.read).toHaveBeenCalledTimes(2);
  await pass(24 * MS_PER_HOUR);
  expect(env.read).toHaveBeenCalledTimes(2);
});
