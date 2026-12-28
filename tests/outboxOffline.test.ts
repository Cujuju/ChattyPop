// While the desktop can't be reached, a waiting message is tried every AUTO_RETRY_MS and shows as failed in between.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerSend } from '@shared/compose';
import { AUTO_RETRY_MS } from '../src/renderer/src/state/outboxQueue';
import { acceptedMessage } from './postedMessageFixture';
import { outboxWindow, type OutboxWindow } from './outboxWindowFixture';

const CHANNEL = '200000000000000001';
/** How long an unreachable desktop takes to fail a call. */
const FAIL_MS = 1000;
const RETRIES = 3;
const message: OwnerSend = { channelId: CHANNEL, text: 'hello', nonce: '1300000000000000000', files: [], replyTo: null, stickerId: null, gif: null, accountId: null };

let app: OutboxWindow;
let calls: number;
const offline = async (): Promise<never> => {
  calls++;
  await new Promise((resolve) => setTimeout(resolve, FAIL_MS));
  throw app.unreachable();
};
const enqueue = (files: File[]) => app.enqueue({ channelId: CHANNEL, label: 'hello', message, files, mentions: {}, draft: null });
const shown = () => app.outgoing(CHANNEL).map((o) => o.status);

beforeEach(async () => {
  // Before the build: the outbox takes Date.now as it loads.
  vi.useFakeTimers();
  app = await outboxWindow();
  app.unlock(true);
  calls = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a message sent while the desktop is unreachable', () => {
  it('goes again every AUTO_RETRY_MS, failed in between, and at once when the connection is back', async () => {
    app.desktop.send = offline;
    enqueue([]);
    await vi.advanceTimersByTimeAsync(FAIL_MS);
    expect(shown()).toEqual(['failed']);
    await vi.advanceTimersByTimeAsync(RETRIES * (AUTO_RETRY_MS + FAIL_MS));
    expect(calls).toBe(1 + RETRIES);
    expect(shown()).toEqual(['failed']);
    app.desktop.send = async (m) => acceptedMessage(m);
    app.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual([]);
  });

  it('keeps each channel’s own retry time', async () => {
    const other = '200000000000000002';
    app.desktop.send = offline;
    enqueue([]);
    await vi.advanceTimersByTimeAsync(FAIL_MS);
    app.enqueue({ channelId: other, label: 'other', message: { ...message, channelId: other, nonce: 'other' }, files: [], mentions: {}, draft: null });
    await vi.advanceTimersByTimeAsync(FAIL_MS);
    app.desktop.send = async (m) => acceptedMessage(m);
    await vi.advanceTimersByTimeAsync(AUTO_RETRY_MS - FAIL_MS);
    expect(shown()).toEqual([]);
    expect(app.outgoing(other)[0]?.status).toBe('failed');
    await vi.advanceTimersByTimeAsync(FAIL_MS);
    expect(app.outgoing(other)).toEqual([]);
  });

  it('remembers a reconnect while sending and retries only once for it', async () => {
    app.desktop.send = offline;
    enqueue([]);
    app.online();
    await vi.advanceTimersByTimeAsync(2 * FAIL_MS);
    expect(calls).toBe(2);
    expect(shown()).toEqual(['failed']);
  });

  it('starts its upload no more often than that', async () => {
    app.desktop.uploadLimit = offline;
    enqueue([new File(['x'], 'a.txt')]);
    await vi.advanceTimersByTimeAsync(FAIL_MS + RETRIES * (AUTO_RETRY_MS + FAIL_MS));
    expect(calls).toBe(1 + RETRIES);
    expect(shown()).toEqual(['failed']);
  });
});
