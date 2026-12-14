// Draft uploads live only in this page; IndexedDB keeps files without their upload associations.
import { unwrap } from 'solid-js/store';
import type { SavedDraftFile } from './draftFiles';

type Phase = 'preparing' | 'uploading';
interface Result { file: SavedDraftFile; token: string }
interface Upload {
  channelId: string;
  accountId: string | null;
  original: SavedDraftFile;
  active: boolean;
  claimed: boolean;
  phase: Phase;
  progress: number;
  observer?: (phase: Phase, progress: number) => void;
  done: Promise<Result | null>;
}
interface Deps {
  unlocked(): boolean;
  accountId(): string | null;
  prepare(channelId: string, files: File[], progress: (p: number) => void): Promise<File[]>;
  upload(channelId: string, accountId: string | null, files: SavedDraftFile[], progress: (p: number) => void): Promise<string[]>;
}
const uploads = new WeakMap<object, Upload>();
let deps: Deps | undefined;
export const configureDraftUploads = (value: Deps): void => { deps = value; };

export function copyDraftUpload(from: object, to: object): void {
  const upload = uploads.get(unwrap(from));
  if (upload) uploads.set(unwrap(to), upload);
}

export function abandonDraftUpload(file: object): void {
  const upload = uploads.get(unwrap(file));
  if (upload) upload.active = false;
  uploads.delete(unwrap(file));
}

/** Prepares and uploads a batch of attached files in one uploadLimit + prepareUploads round-trip. */
export function startDraftUploads(channelId: string, files: readonly SavedDraftFile[]): void {
  const d = deps;
  if (!files.length || !d?.unlocked()) return;
  const accountId = d.accountId();
  const items = files.map((file) => {
    const original = { ...file };
    const upload: Upload = { channelId, accountId, original, active: true, claimed: false, phase: 'preparing', progress: 0, done: Promise.resolve(null) };
    uploads.set(unwrap(file), upload);
    return upload;
  });
  const report = (targets: readonly Upload[], phase: Phase, progress: number): void => {
    for (const u of targets) {
      if (!u.active) continue;
      u.phase = phase;
      u.progress = progress;
      u.observer?.(phase, progress);
    }
  };
  const batch: Promise<Map<Upload, Result>> = (async () => {
    const prepared = await d.prepare(channelId, items.map((u) => u.original.file), (p) => report(items, 'preparing', p));
    if (!d.unlocked()) return new Map();
    const active: { upload: Upload; ready: SavedDraftFile }[] = [];
    for (const [i, upload] of items.entries()) {
      if (!upload.active) continue;
      active.push({ upload, ready: { ...upload.original, file: prepared[i]! } });
    }
    if (!active.length) return new Map();
    const activeUploads = active.map((a) => a.upload);
    report(activeUploads, 'uploading', 0);
    const tokens = await d.upload(channelId, accountId, active.map((a) => a.ready), (p) => report(activeUploads, 'uploading', p));
    const results = new Map<Upload, Result>();
    for (const [i, { upload, ready }] of active.entries()) {
      if (upload.active && tokens[i]) results.set(upload, { file: ready, token: tokens[i]! });
    }
    return results;
  })().catch(() => new Map<Upload, Result>());
  for (const upload of items) {
    upload.done = batch.then((results) => (upload.active ? (results.get(upload) ?? null) : null));
  }
}

export function startDraftUpload(channelId: string, file: SavedDraftFile): void {
  startDraftUploads(channelId, [file]);
}

export async function takeDraftUpload(channelId: string, accountId: string | null, file: SavedDraftFile, progress: (phase: Phase, p: number) => void): Promise<Result | null> {
  const upload = uploads.get(unwrap(file));
  if (!upload?.active || upload.claimed || upload.channelId !== channelId || upload.accountId !== accountId || upload.original.file !== file.file || upload.original.description !== file.description || upload.original.spoiler !== file.spoiler) return null;
  uploads.delete(unwrap(file));
  upload.claimed = true;
  upload.observer = progress;
  progress(upload.phase, upload.progress);
  try {
    const result = await upload.done;
    const current = upload.active ? result : null;
    upload.active = false;
    return current;
  } finally {
    upload.observer = undefined;
  }
}
