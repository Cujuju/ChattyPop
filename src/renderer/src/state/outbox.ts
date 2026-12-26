// Each page persists its outbox in IndexedDB. On unlock, adopts queues from departed pages, including pre-reload owners.
import { batchWrites, containedRoot } from '@plugin-sdk/renderer/containment';
import { createEffect } from 'solid-js';
import { api } from '@/api';
import { MAX_CONCURRENT_UPLOADS, POST_WINDOW_PASSED, UPLOAD_CHUNK_BYTES, UPLOAD_GONE, mapConcurrent } from '@shared/compose';
import { newNonce } from '@shared/discord';
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/phone';
import { isPostingLocked } from '@shared/posting';
import { errorText } from '@/ui/format';
import { idbEntries, idbGet, idbSet, whenWritten } from '@/ui/idbStore';
import { restoreDraft, type SavedDraft } from './drafts';
import { savedDraftFile, type DraftFileInput, type SavedDraftFile } from './draftFiles';
import { MS_PER_S } from '@shared/units';
import { SEND_BASE_TIMEOUT_MS, createOutbox, type OutboxRecord } from './outboxQueue';
import { postingUnlocked } from './posting';
import { configureDraftUploads } from './draftUploads';
import { selfId } from './ownMessages';
import { prepareFiles } from './uploadPrep';
import { sentRows } from './outboxSent';
import { markSend, markSendPaint } from './outboxTiming';

export type { Outgoing } from './outboxQueue';

/** Saved queues, one per page: `outbox:<page id>`. */
const KEY_PREFIX = 'outbox:';
/** Held by each page while it lives; a saved queue whose page holds none is left over. */
const LIVE_LOCK_PREFIX = 'chattypop-outbox-live:';
/** One page at a time takes left-over queues, so two never send the same one. */
const CLAIM_LOCK = 'chattypop-outbox-claim';
/** Unique per page load (crypto.randomUUID needs a secure context; a snowflake doesn't). */
const pageId = newNonce();
const ownKey = KEY_PREFIX + pageId;
/** Each message's files, stored once by its nonce: queue saves rewrite records often, and files can be gigabytes. */
const FILES_PREFIX = 'outbox-files:';
/** Nonces whose files this page has stored. */
const keptFiles = new Set<string>();

/** Saves the queue's records without their files; each message's files are written once and removed with it. */
function saveQueue(records: OutboxRecord<SavedDraft>[]): void {
  const live = new Set(records.map((r) => r.message.nonce));
  for (const r of records) {
    if (!r.files.length || keptFiles.has(r.message.nonce)) continue;
    keptFiles.add(r.message.nonce);
    idbSet(FILES_PREFIX + r.message.nonce, r.files);
  }
  for (const nonce of keptFiles) {
    if (live.has(nonce)) continue;
    keptFiles.delete(nonce);
    idbSet(FILES_PREFIX + nonce, undefined);
  }
  // The draft holds the same files (for Edit): stripped too, and given back from the message's on load.
  idbSet(ownKey, records.length ? records.map((r) => ({ ...r, files: [], draft: r.draft && { ...r.draft, files: [] } })) : undefined);
}

/** Saved records with their files read back; this page now keeps those files. */
async function withFiles(records: OutboxRecord<SavedDraft>[]): Promise<OutboxRecord<SavedDraft>[]> {
  return Promise.all(
    records.map(async (r) => {
      const files = ((await idbGet<DraftFileInput[]>(FILES_PREFIX + r.message.nonce)) ?? r.files ?? []).map(savedDraftFile);
      if (files.length) keptFiles.add(r.message.nonce);
      return { ...r, files, draft: r.draft && { ...r.draft, files } };
    }),
  );
}

/** A slow phone uplink (~2 Mbit/s); a piece slower than this counts as stalled. */
const MIN_UPLOAD_BYTES_PER_S = 256 * 1024;
/** Remote/phone transports cross a single WAN uplink with base64 chunks: serialize to avoid saturating the link. */
const REMOTE_CONCURRENT_UPLOADS = 1;
const isRemoteSurface = (): boolean => {
  const surface = typeof document !== 'undefined' ? document.documentElement?.dataset?.['surface'] : undefined;
  return surface === 'companion' || surface === 'remote';
};
/** Scales per-piece stall timeout by the active concurrency cap so a ~2 Mbit/s uplink doesn't false-timeout under parallel uploads. */
export const pieceTimeoutMs = (concurrency: number): number =>
  SEND_BASE_TIMEOUT_MS + ((UPLOAD_CHUNK_BYTES * Math.max(1, concurrency)) / MIN_UPLOAD_BYTES_PER_S) * MS_PER_S;

/** Page-wide upload semaphore so overlapping early video/image batches share one concurrency ceiling and timeout budget. */
let activeUploads = 0;
const uploadWaiters: (() => void)[] = [];
const uploadConcurrencyLimit = (): number => (isRemoteSurface() ? REMOTE_CONCURRENT_UPLOADS : MAX_CONCURRENT_UPLOADS);

async function acquireUploadSlot(signal: AbortSignal): Promise<() => void> {
  const limit = uploadConcurrencyLimit();
  while (activeUploads >= limit) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const wake = (): void => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => {
        const index = uploadWaiters.indexOf(wake);
        if (index >= 0) uploadWaiters.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      uploadWaiters.push(wake);
    });
  }
  if (signal.aborted) {
    // Pass the freed slot to the next waiter if aborted between wake and resume.
    uploadWaiters.shift()?.();
    signal.throwIfAborted();
  }
  activeUploads++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeUploads--;
    uploadWaiters.shift()?.();
  };
}

/** `call`, or DesktopUnreachableError once `ms` passes; aborts immediately when `signal` fires. */
function unstalled<T>(call: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stalled = new Promise<never>((_, reject) => {
    if (signal) {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => reject(new DesktopUnreachableError()), ms);
  });
  return Promise.race([call, stalled]).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  });
}

/** Uploads files to their Discord slots in pieces, page-wide concurrency bounded, as `accountId` only; resolves the slots' tokens. One no longer `wanted` stops at its next piece. */
export async function uploadFiles(channelId: string, accountId: string | null, files: SavedDraftFile[], progress: (fraction: number) => void, wanted: (index: number) => boolean = () => true): Promise<string[]> {
  if (!files.length) return [];
  const slots = await unstalled(
    api.discord.prepareUploads(channelId, files.map((f) => ({ name: f.file.name, size: f.file.size, description: f.description, spoiler: f.spoiler })), accountId),
    SEND_BASE_TIMEOUT_MS,
  );
  const limit = uploadConcurrencyLimit();
  const chunkTimeoutMs = pieceTimeoutMs(limit);
  let total = files.reduce((n, f) => n + f.file.size, 0);
  let sent = 0;
  await mapConcurrent(slots, Math.min(limit, slots.length), async (slot, i, signal) => {
    const release = await acquireUploadSlot(signal);
    try {
      const file = files[i]!.file;
      /** No longer wanted from `offset` on: the rest leaves the total. */
      const dropped = (offset: number): boolean => {
        if (wanted(i)) return false;
        total -= file.size - offset;
        return true;
      };
      for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
        signal.throwIfAborted();
        if (dropped(offset)) return; // unread: a removed file may be gone from disk, and its failed read would end the batch
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await file.slice(offset, offset + UPLOAD_CHUNK_BYTES).arrayBuffer());
        } catch (error) {
          if (dropped(offset)) return;
          throw error;
        }
        signal.throwIfAborted();
        if (dropped(offset)) return; // removed while it was read
        await unstalled(api.discord.uploadChunk(slot.token, offset, bytes), chunkTimeoutMs, signal);
        sent += bytes.length;
        progress(total ? sent / total : 1);
      }
      signal.throwIfAborted();
      if (!wanted(i)) return;
      await unstalled(api.discord.finishUpload(slot.token), SEND_BASE_TIMEOUT_MS, signal);
    } finally {
      release();
    }
  });
  if (!total) progress(1);
  return slots.map((s) => s.token);
}

const uploadLimit = (channelId: string): Promise<number> => unstalled(api.discord.uploadLimit(channelId), SEND_BASE_TIMEOUT_MS);
const prepare = async (channelId: string, files: File[], progress: (p: number) => void, limitBytes?: number, signal?: AbortSignal): Promise<File[]> =>
  prepareFiles(files, limitBytes ?? (await uploadLimit(channelId)), progress, signal);

configureDraftUploads({ unlocked: postingUnlocked, accountId: () => selfId(), uploadLimit, prepare, upload: uploadFiles });

const box = createOutbox<SavedDraft>({
  send: (m) => api.discord.send(m),
  accept: sentRows.accept,
  mark: (phase, nonce, id, messageId) => {
    if (phase === 'accepted') {
      if (messageId) markSendPaint('sent-row-painted', nonce, messageId);
      return;
    }
    markSend(phase, nonce);
    if (phase === 'enqueue') markSendPaint('pending-painted', nonce, `pending-${id}`);
  },
  prepare,
  upload: uploadFiles,
  uploadGone: (err) => err instanceof Error && err.message.includes(UPLOAD_GONE),
  windowPassed: (err) => err instanceof Error && err.message.includes(POST_WINDOW_PASSED),
  errorText,
  unreachable: (err) => err instanceof DesktopUnreachableError,
  restore: restoreDraft,
  save: saveQueue,
  now: Date.now,
  unlocked: postingUnlocked,
  locked: isPostingLocked,
});
export const outgoing = (channelId: string) => box.outgoing(channelId).filter((m) => !sentRows.hasArchived(m.nonce));
// A failed message hidden above would hold the channel's queue with no row to retry or discard.
containedRoot(() => createEffect(() => box.dropPosted(sentRows.hasArchived)));
export const { sendingDismissed, dismissSending, enqueue, retrySend, editSend, discardSend } = box;

type SavedQueue = [key: string, records: OutboxRecord<SavedDraft>[]];

/** Sends `queues` from this page; its own save lands before theirs are removed, so a reload between loses none. */
async function adopt(queues: SavedQueue[]): Promise<void> {
  if (!queues.length) return;
  const records = await withFiles(queues.flatMap(([, r]) => r));
  // Dropping a posted one saves the queue: only once all are in, or the files of those still to load would go.
  batchWrites(() => box.load(records));
  for (const [key] of queues) idbSet(key, undefined);
}

async function adoptLeftovers(): Promise<void> {
  const locks = navigator.locks as LockManager | undefined;
  // Without secure-context Web Locks, concurrent HTTP pages can adopt identical queues. Discord nonce deduplication covers only a limited interval.
  if (!locks) return adopt((await idbEntries<OutboxRecord<SavedDraft>[]>(KEY_PREFIX)).filter(([key]) => key !== ownKey));
  await new Promise<void>((held) => void locks.request(LIVE_LOCK_PREFIX + pageId, () => (held(), new Promise<never>(() => {}))));
  await locks.request(CLAIM_LOCK, async () => {
    const live = new Set((await locks.query()).held?.map((l) => l.name));
    const saved = await idbEntries<OutboxRecord<SavedDraft>[]>(KEY_PREFIX);
    await adopt(saved.filter(([key]) => key !== ownKey && !live.has(LIVE_LOCK_PREFIX + key.slice(KEY_PREFIX.length))));
    await whenWritten();
  });
}
// Posting locks suspend sends. First unlock adopts abandoned queues once per page; relocking suspends until another unlock.
let adopted = false;
containedRoot(() =>
  createEffect(() => {
    if (!postingUnlocked()) return box.suspend();
    if (!adopted) {
      adopted = true;
      void adoptLeftovers();
    }
    box.resume();
  }),
);

// Back online, or the phone's event stream reconnected: what couldn't reach the desktop goes again (not while locked).
window.addEventListener('online', box.retryUnreachable);
window.addEventListener(DESKTOP_CONNECTED_EVENT, box.retryUnreachable);
