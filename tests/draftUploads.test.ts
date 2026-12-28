import { createRequire } from 'node:module';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SavedDraftFile, DraftFileInput } from '../src/renderer/src/state/draftFiles';
import { UPLOAD_CHUNK_BYTES, UPLOAD_GONE } from '@shared/compose';
import { acceptedMessage } from './postedMessageFixture';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
const env = vi.hoisted(() => ({
  unlocked: true, account: 'owner', count: 0,
  uploadLimit: vi.fn(async () => 10000),
  prepareUploads: vi.fn(), uploadChunk: vi.fn(), finishUpload: vi.fn(), send: vi.fn(),
  prepare: vi.fn(),
}));
vi.mock('@/api', () => ({ api: { discord: {
  uploadLimit: env.uploadLimit,
  prepareUploads: env.prepareUploads, uploadChunk: env.uploadChunk, finishUpload: env.finishUpload, send: env.send,
} } }));
vi.mock('@/ui/idbStore', () => ({ idbEntries: async () => [], idbSet: () => undefined, onFlush: () => undefined, whenWritten: async () => undefined }));
vi.mock('@/ui/format', () => ({ errorText: String }));
vi.mock('../src/renderer/src/state/ownMessages', () => ({ selfId: () => env.account }));
vi.mock('../src/renderer/src/state/posting', () => ({ postingUnlocked: () => env.unlocked }));
vi.mock('../src/renderer/src/state/reply', () => ({ restoreReply: () => undefined }));
vi.mock('../src/renderer/src/state/uploadPrep', () => ({ prepareFiles: env.prepare }));
vi.mock('../src/renderer/src/state/outboxSent', () => ({ sentRows: { accept: () => undefined, hasArchived: () => false } }));
vi.stubGlobal('navigator', {});
vi.stubGlobal('window', { addEventListener: () => undefined });
URL.createObjectURL = () => 'blob:preview';
URL.revokeObjectURL = () => undefined;
const draftsPath = '../src/renderer/src/state/drafts';
const outboxPath = '../src/renderer/src/state/outbox';
interface Draft { text: string; files: SavedDraftFile[]; emoji: []; reply: null }
const drafts = await import(draftsPath) as {
  attachFiles(channel: string, files: DraftFileInput[]): void;
  attachLongPaste(channel: string, event: unknown, field: unknown): boolean;
  draftFiles(channel: string): (SavedDraftFile & { id: number })[];
  draftError(channel: string): string | null;
  takeDraft(channel: string, reply: null, sending?: boolean): Draft;
  snapshotDraft(channel: string, reply: null): Draft;
  restoreDraft(channel: string, draft: Draft): boolean;
  removeFile(channel: string, id: number): void;
  setFileOptions(channel: string, id: number, options: { description: string; spoiler: boolean }): void;
};
// Renderer imports use variable paths to keep the node type-check outside the renderer graph.
const box = await import(outboxPath) as {
  enqueue(job: import('../src/renderer/src/state/outboxQueue').OutboxJob<unknown>): void;
  outgoing(channelId: string): { phase: string | null; progress: number | null; status: string }[];
  uploadFiles(channelId: string, accountId: string | null, files: SavedDraftFile[], progress: (p: number) => void, wanted?: (index: number) => boolean): Promise<string[]>;
  pieceTimeoutMs(concurrency: number): number;
};
let channel = 0;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};
function attach() {
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [new File(['bytes'], 'first.txt')]);
  return id;
}
function send(id: string) {
  const draft = drafts.takeDraft(id, null, true);
  box.enqueue({ channelId: id, label: '', message: { channelId: id, accountId: env.account, nonce: id, text: '', files: [], replyTo: null, stickerId: null, gif: null }, files: draft.files, mentions: {}, draft });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('document', undefined);
  env.unlocked = true;
  env.account = 'owner';
  env.count = 0;
  env.uploadLimit.mockResolvedValue(10000);
  env.prepare.mockImplementation(async (files: File[]) => files);
  env.prepareUploads.mockImplementation(async (_c, files) => files.map(() => ({ token: `t${++env.count}` })));
  env.uploadChunk.mockResolvedValue(undefined);
  env.finishUpload.mockResolvedValue(undefined);
  env.send.mockImplementation(async (m) => acceptedMessage(m));
});

it('reuses a finished upload without preparing another slot', async () => {
  const id = attach();
  await settle();
  expect(env.finishUpload).toHaveBeenCalledWith('t1');
  send(id);
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.prepare).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads.mock.calls[0]![2]).toBe('owner');
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1']);
});

it('waits for an in-flight upload and forwards its progress', async () => {
  const gate = deferred();
  env.uploadChunk.mockReturnValueOnce(gate.promise);
  const id = attach();
  await settle();
  send(id);
  await settle();
  expect(env.send).not.toHaveBeenCalled();
  expect(box.outgoing(id)[0]!.phase).toBe('uploading');
  gate.resolve();
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1']);
});

it.each(['options', 'removal', 'clear', 'failure'] as const)('falls back after %s', async (reason) => {
  if (reason === 'failure') env.finishUpload.mockRejectedValueOnce(new Error('offline'));
  const id = attach();
  await settle();
  const file = drafts.draftFiles(id)[0]!;
  if (reason === 'options') {
    drafts.setFileOptions(id, file.id, { description: 'changed', spoiler: true });
    drafts.setFileOptions(id, file.id, { description: '', spoiler: false });
  }
  if (reason === 'removal' || reason === 'clear') {
    const snapshot = drafts.snapshotDraft(id, null);
    if (reason === 'removal') drafts.removeFile(id, file.id);
    else drafts.takeDraft(id, null);
    drafts.restoreDraft(id, snapshot);
  }
  expect(drafts.draftError(id)).toBeNull();
  send(id);
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(2);
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t2']);
});

it('keeps file order with mixed early and send-time uploads', async () => {
  const id = attach();
  await settle();
  env.unlocked = false;
  drafts.attachFiles(id, [new File(['second'], 'second.txt')]);
  env.unlocked = true;
  drafts.attachFiles(id, [new File(['third'], 'third.txt')]);
  await settle();
  send(id);
  await settle();
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1', 't3', 't2']);
});

it.each(['account', 'channel'] as const)('rejects an upload for another %s', async (reason) => {
  const id = attach();
  await settle();
  if (reason === 'account') env.account = 'another';
  const draft = drafts.takeDraft(id, null, true);
  const target = reason === 'channel' ? `channel-${channel++}` : id;
  box.enqueue({ channelId: target, label: '', message: { channelId: target, accountId: env.account, nonce: target, text: '', files: [], replyTo: null, stickerId: null, gif: null }, files: draft.files, mentions: {}, draft });
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(2);
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t2']);
});

it('re-uploads an expired early token on UPLOAD_GONE', async () => {
  const id = attach();
  await settle();
  env.send.mockRejectedValueOnce(new Error(UPLOAD_GONE));
  send(id);
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(2);
  expect(env.send.mock.calls.map(([m]) => m.uploads)).toEqual([['t1'], ['t2']]);
  expect(box.outgoing(id)).toEqual([]);
});

it('starts an upload for long-paste files', async () => {
  const id = `channel-${channel++}`;
  drafts.attachLongPaste(id, { clipboardData: { files: [], getData: () => 'x'.repeat(5000) }, preventDefault: () => undefined },
    { value: '', selectionStart: 0, selectionEnd: 0 });
  await settle();
  expect(env.prepareUploads.mock.calls[0]![1][0].name).toBe('message.txt');
});

it('skips uploads while locked and uploads restored files at send', async () => {
  env.unlocked = false;
  const id = attach();
  await settle();
  expect(env.prepareUploads).not.toHaveBeenCalled();
  const saved = drafts.takeDraft(id, null);
  drafts.restoreDraft(id, { ...saved, files: saved.files.map((f) => ({ ...f })) });
  env.unlocked = true;
  send(id);
  await settle();
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1']);
});

it('uses prepared bytes and attachment options for the early slot', async () => {
  const prepared = new File(['small'], 'encoded.mp4');
  env.prepare.mockResolvedValueOnce([prepared]);
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [{ file: new File(['original'], 'original.mov'), description: 'clip', spoiler: true }]);
  await settle();
  expect(env.prepareUploads.mock.calls[0]![1]).toEqual([{ name: 'encoded.mp4', size: prepared.size, description: 'clip', spoiler: true }]);
  send(id);
  await settle();
  expect(env.prepare).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
});

it('abandons an upload removed while preparation is pending', async () => {
  const gate = deferred();
  env.prepare.mockImplementationOnce(async (files: File[]) => { await gate.promise; return files; });
  const id = attach();
  const file = drafts.draftFiles(id)[0]!;
  drafts.removeFile(id, file.id);
  gate.resolve();
  await settle();
  expect(env.prepareUploads).not.toHaveBeenCalled();
});

it('stops an upload removed while its pieces go, so on the phone the next file goes at once', async () => {
  vi.stubGlobal('document', { documentElement: { dataset: { surface: 'companion' } } });
  const gate = deferred();
  env.uploadChunk.mockReturnValueOnce(gate.promise);
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [new File([new Uint8Array(3 * UPLOAD_CHUNK_BYTES)], 'wrong.zip')]);
  await vi.waitFor(() => expect(env.uploadChunk).toHaveBeenCalledTimes(1));
  drafts.removeFile(id, drafts.draftFiles(id)[0]!.id);
  drafts.attachFiles(id, [new File(['right'], 'right.txt')]);
  gate.resolve();
  await vi.waitFor(() => expect(env.finishUpload).toHaveBeenCalledWith('t2'));
  expect(env.uploadChunk.mock.calls.map(([token]) => token)).toEqual(['t1', 't2']);
  expect(env.finishUpload).toHaveBeenCalledTimes(1);
});

it('sends no piece of a file removed while that piece was read', async () => {
  const file = new File(['wrong'], 'wrong.txt');
  const read = deferred();
  const piece = { arrayBuffer: vi.fn(async () => { await read.promise; return new ArrayBuffer(file.size); }) };
  vi.spyOn(file, 'slice').mockReturnValue(piece as unknown as Blob);
  let wanted = true;
  const done = box.uploadFiles('any', 'owner', [{ file, description: '', spoiler: false }], () => undefined, () => wanted);
  await vi.waitFor(() => expect(piece.arrayBuffer).toHaveBeenCalled());
  wanted = false;
  read.resolve();
  await done;
  expect(env.uploadChunk).not.toHaveBeenCalled();
  expect(env.finishUpload).not.toHaveBeenCalled();
});

it('does not read on in a removed file, so one gone from disk leaves the rest of the batch going', async () => {
  const gone = new File([new Uint8Array(2 * UPLOAD_CHUNK_BYTES)], 'gone.zip');
  const slice = gone.slice.bind(gone);
  vi.spyOn(gone, 'slice').mockImplementation((start, end) => (start ? { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } as unknown as Blob : slice(start, end)));
  const files: SavedDraftFile[] = [gone, new File(['kept'], 'kept.txt')].map((file) => ({ file, description: '', spoiler: false }));
  let wanted = true;
  env.uploadChunk.mockImplementationOnce(async () => { wanted = false; });
  await box.uploadFiles('any', 'owner', files, () => undefined, (i) => i !== 0 || wanted);
  expect(env.finishUpload.mock.calls).toEqual([['t2']]);
});

it.each([true, false])('ignores a failed read only if removed during the read (removed=%s)', async (remove) => {
  const gone = new File(['gone'], 'gone.txt');
  const read = deferred();
  const piece = { arrayBuffer: vi.fn(async () => { await read.promise; throw new Error('NotReadableError'); }) };
  vi.spyOn(gone, 'slice').mockReturnValue(piece as unknown as Blob);
  const files = [gone, new File(['kept'], 'kept.txt')].map((file) => ({ file, description: '', spoiler: false }));
  let wanted = true;
  const done = box.uploadFiles('any', 'owner', files, () => undefined, (i) => i !== 0 || wanted);
  await vi.waitFor(() => expect(piece.arrayBuffer).toHaveBeenCalled());
  wanted = !remove;
  read.resolve();
  if (!remove) return void await expect(done).rejects.toThrow('NotReadableError');
  await done;
  expect(env.finishUpload.mock.calls).toEqual([['t2']]);
});

it('counts progress without a file no longer wanted', async () => {
  const files: SavedDraftFile[] = ['dropped', 'kept'].map((name) => ({ file: new File([name], name), description: '', spoiler: false }));
  const progress = vi.fn();
  await box.uploadFiles('any', 'owner', files, progress, (i) => files[i]!.file.name === 'kept');
  expect(env.finishUpload.mock.calls).toEqual([['t2']]);
  expect(progress.mock.lastCall).toEqual([1]);
});

it('stops encoding a video removed from its draft', async () => {
  let signal: AbortSignal | undefined;
  env.prepare.mockImplementationOnce((_files: File[], _limit: number, _progress: unknown, s?: AbortSignal) => new Promise(() => { signal = s; }));
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [new File(['vid'], 'clip.mp4', { type: 'video/mp4' })]);
  await settle();
  expect(signal?.aborted).toBe(false);
  drafts.removeFile(id, drafts.draftFiles(id)[0]!.id);
  expect(signal?.aborted).toBe(true);
});

it('batches multi-file attach into one prepare + one prepareUploads and uploads concurrently in slot order', async () => {
  const id = `channel-${channel++}`;
  let inFlight = 0;
  let peak = 0;
  const gates = new Map<string, ReturnType<typeof deferred>>();
  env.uploadChunk.mockImplementation(async (token: string) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    const g = deferred();
    gates.set(token, g);
    await g.promise;
    inFlight--;
  });
  const files = Array.from({ length: 6 }, (_, i) => new File([`body-${i}`], `f${i}.txt`));
  drafts.attachFiles(id, files);
  await settle();
  // One prepare (one uploadLimit) and one prepareUploads for the whole 6-file batch.
  expect(env.prepare).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads.mock.calls[0]![1]).toHaveLength(6);
  // Bounded concurrency: 4 files upload concurrently, 2 wait until slots free.
  expect(peak).toBe(4);
  expect(gates.size).toBe(4);
  // Finish out of order (t4, t3, t2, t1) to verify slot order is preserved.
  gates.get('t4')!.resolve();
  gates.get('t3')!.resolve();
  await settle();
  expect(gates.size).toBe(6);
  expect(peak).toBe(4);
  for (const g of gates.values()) g.resolve();
  await settle();
  send(id);
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1', 't2', 't3', 't4', 't5', 't6']);
});

it('excludes a file removed mid-prepare from the batched upload while still uploading the rest', async () => {
  const gate = deferred();
  env.prepare.mockImplementationOnce(async (files: File[]) => { await gate.promise; return files; });
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [new File(['a'], 'a.txt'), new File(['b'], 'b.txt'), new File(['c'], 'c.txt')]);
  const middle = drafts.draftFiles(id)[1]!;
  drafts.removeFile(id, middle.id);
  gate.resolve();
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads.mock.calls[0]![1].map((f: { name: string }) => f.name)).toEqual(['a.txt', 'c.txt']);
  send(id);
  await settle();
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1', 't2']);
});

it('uploads images immediately without waiting for a video to encode, and isolates video prep failure', async () => {
  const videoGate = deferred();
  env.prepare.mockImplementation(async (files: File[]) => {
    if (files.some((f) => f.name.endsWith('.mp4'))) {
      await videoGate.promise;
      throw new Error('video too big');
    }
    return files;
  });
  const id = `channel-${channel++}`;
  drafts.attachFiles(id, [
    new File(['img1'], 'a.png', { type: 'image/png' }),
    new File(['img2'], 'b.png', { type: 'image/png' }),
    new File(['vid'], 'clip.mp4', { type: 'video/mp4' }),
  ]);
  await settle();
  // Images uploaded in 1 batch while video is still preparing; draftUploads made only 1 uploadLimit call (plus attachFiles's refreshLimit).
  expect(env.prepareUploads).toHaveBeenCalledTimes(1);
  expect(env.prepareUploads.mock.calls[0]![1].map((f: { name: string }) => f.name)).toEqual(['a.png', 'b.png']);
  expect(env.finishUpload).toHaveBeenCalledWith('t1');
  expect(env.finishUpload).toHaveBeenCalledWith('t2');
  expect(env.uploadLimit).toHaveBeenCalledTimes(2);
  // Video prep failure does not discard the images' finished early uploads.
  videoGate.resolve();
  await settle();
  env.prepare.mockImplementation(async (files: File[]) => files);
  send(id);
  await settle();
  expect(env.prepareUploads).toHaveBeenCalledTimes(2);
  expect(env.prepareUploads.mock.calls[1]![1].map((f: { name: string }) => f.name)).toEqual(['clip.mp4']);
  expect(env.send.mock.calls[0]![0].uploads).toEqual(['t1', 't2', 't3']);
});

it('scales piece timeout with concurrency and aborts sibling chunk loops on first error', async () => {
  expect(box.pieceTimeoutMs(4)).toBeGreaterThan(box.pieceTimeoutMs(1) * 2);
  const id = `channel-${channel++}`;
  const chunkGates = new Map<string, ReturnType<typeof deferred>>();
  env.uploadChunk.mockImplementation(async (token: string) => {
    if (token === 't1') throw new Error('boom');
    const g = deferred();
    chunkGates.set(token, g);
    await g.promise;
  });
  const files: SavedDraftFile[] = Array.from({ length: 4 }, (_, i) => ({
    file: new File([new Uint8Array(10)], `f${i}.bin`),
    description: '',
    spoiler: false,
  }));
  await expect(box.uploadFiles(id, 'owner', files, () => undefined)).rejects.toThrow('boom');
  // Sibling uploads must not proceed to finishUpload even if their in-flight chunk later resolves.
  for (const g of chunkGates.values()) g.resolve();
  await settle();
  expect(env.finishUpload).not.toHaveBeenCalled();
});

it('caps total in-flight uploads page-wide across overlapping image and video batches', async () => {
  const id = `channel-${channel++}`;
  let inFlight = 0;
  let peak = 0;
  const gates: ReturnType<typeof deferred>[] = [];
  env.uploadChunk.mockImplementation(async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    const g = deferred();
    gates.push(g);
    await g.promise;
    inFlight--;
  });
  drafts.attachFiles(id, [
    new File(['a'], 'a.png', { type: 'image/png' }),
    new File(['b'], 'b.png', { type: 'image/png' }),
    new File(['c'], 'c.png', { type: 'image/png' }),
    new File(['d'], 'd.png', { type: 'image/png' }),
    new File(['v1'], 'v1.mp4', { type: 'video/mp4' }),
    new File(['v2'], 'v2.mp4', { type: 'video/mp4' }),
  ]);
  await settle();
  expect(peak).toBe(4);
  expect(gates).toHaveLength(4);
  for (const g of gates.splice(0)) g.resolve();
  await settle();
  expect(peak).toBe(4);
  expect(gates).toHaveLength(2);
  for (const g of gates.splice(0)) g.resolve();
  await settle();
  expect(env.finishUpload).toHaveBeenCalledTimes(6);
});
