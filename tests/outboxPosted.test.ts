// A message whose answer was lost may still have posted. Once archived it leaves the outbox, where, hidden, it would hold every later one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerSend } from '@shared/compose';
import { postedArchiveMessage } from '@shared/postedMessage';
import { NONCE_DEDUPE_MS } from '../src/renderer/src/state/outboxQueue';
import { acceptedMessage } from './postedMessageFixture';
import { outboxWindow, type OutboxWindow, type SavedRecord } from './outboxWindowFixture';

const CHANNEL = '200000000000000001';
const ACCOUNT = '900000000000000001';
const message = (text: string): OwnerSend => ({ channelId: CHANNEL, text, nonce: `nonce-${text}`, files: [], replyTo: null, stickerId: null, gif: null, accountId: ACCOUNT });
const archived = (text: string) => postedArchiveMessage(acceptedMessage(message(text)).message, `nonce-${text}`);
/** How long an unreachable desktop takes to fail a call. */
const FAIL_MS = 1000;
const settle = () => vi.advanceTimersByTimeAsync(0);

let app: OutboxWindow;
let posted: string[];
const enqueue = (text: string) => app.enqueue({ channelId: CHANNEL, label: text, message: message(text), files: [], mentions: {}, draft: null });
const shown = () => app.outgoing(CHANNEL).map((o) => `${o.text}: ${o.status}`);

/** 'first' is posted, but no answer comes back until its nonce no longer dedupes: only the owner may send it again. */
async function loseFirstAnswer(): Promise<void> {
  app.desktop.send = async (m) => {
    if (!posted.includes(m.text)) posted.push(m.text);
    if (m.text !== 'first') return acceptedMessage(m);
    await new Promise((resolve) => setTimeout(resolve, FAIL_MS));
    throw app.unreachable();
  };
  enqueue('first');
  await vi.advanceTimersByTimeAsync(NONCE_DEDUPE_MS + FAIL_MS);
  app.online();
  await settle();
  expect(shown()).toEqual(['first: failed']);
}

beforeEach(async () => {
  // Before the build: the outbox takes Date.now as it loads.
  vi.useFakeTimers();
  app = await outboxWindow();
  posted = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a posted message whose answer was lost', () => {
  it('no longer holds the messages after it once the archive has it', async () => {
    app.unlock(true);
    await loseFirstAnswer();
    enqueue('second');
    await settle();
    expect(posted).toEqual(['first']);
    app.reconcile([archived('first')]);
    await settle();
    expect(posted).toEqual(['first', 'second']);
    enqueue('third');
    await settle();
    expect(posted).toEqual(['first', 'second', 'third']);
    expect(shown()).toEqual([]);
  });

  it('is dropped too when the archive had it before the send failed', async () => {
    app.unlock(true);
    let fail!: (e: Error) => void;
    app.desktop.send = (m) => {
      posted.push(m.text);
      return m.text === 'first' ? new Promise((_, reject) => (fail = reject)) : Promise.resolve(acceptedMessage(m));
    };
    enqueue('first');
    enqueue('second');
    app.reconcile([archived('first')]);
    fail(app.unreachable());
    await settle();
    expect(posted).toEqual(['first', 'second']);
    expect(shown()).toEqual([]);
  });

  it('keeps holding the rest, with its row, while the archive lacks it', async () => {
    app.unlock(true);
    await loseFirstAnswer();
    enqueue('second');
    app.reconcile([archived('other')]);
    await settle();
    expect(posted).toEqual(['first']);
    expect(shown()).toEqual(['first: failed', 'second: queued']);
  });

  it('dropped from a queue taken over after a reload, leaves the files behind it stored', async () => {
    const file = { file: new File(['x'], 'a.txt'), description: null, spoiler: false };
    const record = (text: string, status: SavedRecord['status'], fileCount: number): SavedRecord => ({
      channelId: CHANNEL, label: text, message: message(text), files: [], draft: null, status, error: null,
      firstSentAt: status === 'failed' ? Date.now() - NONCE_DEDUPE_MS : null, unreachable: false, uploads: null, fileCount,
    });
    app.storage.values.set('outbox:left', [record('first', 'failed', 0), record('second', 'queued', 1)]);
    app.storage.values.set('outbox-files:nonce-second', [file]);
    app.desktop.uploadLimit = () => new Promise(() => {});
    app.reconcile([archived('first')]);
    app.unlock(true);
    await settle();
    expect(shown()).toEqual(['second: sending']);
    expect(app.storage.removed).toEqual(['outbox:left']);
  });
});
