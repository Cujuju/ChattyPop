// Draft uploads live only in this page; IndexedDB keeps files without their upload associations.
import { unwrap } from 'solid-js/store';
import { mediaKind } from '@shared/media';
import type { SavedDraftFile } from './draftFiles';

type Phase = 'preparing' | 'uploading';
interface Result { file: SavedDraftFile; token: string }
interface Upload {
  channelId: string;
  accountId: string | null;
  original: SavedDraftFile;
  active: boolean;
  /** Aborted once the file leaves its draft. */
  abandoned: AbortController;
  claimed: boolean;
  phase: Phase;
  progress: number;
  observer?: (phase: Phase, progress: number) => void;
  done: Promise<Result | null>;
}
interface Deps {
  unlocked(): boolean;
  accountId(): string | null;
  uploadLimit?(channelId: string): Promise<number>;
  prepare(channelId: string, files: File[], progress: (p: number) => void, limitBytes?: number, signal?: AbortSignal): Promise<File[]>;
  upload(channelId: string, accountId: string | null, files: SavedDraftFile[], progress: (p: number) => void, wanted: (index: number) => boolean): Promise<string[]>;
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
  if (upload) {
    upload.active = false;
    upload.abandoned.abort();
  }
  uploads.delete(unwrap(file));
}

const isVideoFile = (file: File): boolean => mediaKind({ contentType: file.type, filename: file.name }) === 'video';

/** Runs prepare + upload for one group (all non-videos together, or one video independently), sharing `limitPromise`. */
function runGroup(
  d: Deps,
  channelId: string,
  accountId: string | null,
  items: readonly Upload[],
  limitPromise: Promise<number> | undefined,
): void {
  const report = (targets: readonly Upload[], phase: Phase, progress: number): void => {
    for (const u of targets) {
      if (!u.active) continue;
      u.phase = phase;
      u.progress = progress;
      u.observer?.(phase, progress);
    }
  };
  const group: Promise<Map<Upload, Result>> = (async () => {
    const limitBytes = limitPromise ? await limitPromise : undefined;
    if (!d.unlocked() || !items.some((u) => u.active)) return new Map();
    // Only a video takes long to prepare, and it is alone in its group.
    const signal = items.length === 1 ? items[0]!.abandoned.signal : undefined;
    const prepared = await d.prepare(channelId, items.map((u) => u.original.file), (p) => report(items, 'preparing', p), limitBytes, signal);
    if (!d.unlocked()) return new Map();
    const active: { upload: Upload; ready: SavedDraftFile }[] = [];
    for (const [i, upload] of items.entries()) {
      if (!upload.active) continue;
      active.push({ upload, ready: { ...upload.original, file: prepared[i]! } });
    }
    if (!active.length) return new Map();
    const activeUploads = active.map((a) => a.upload);
    report(activeUploads, 'uploading', 0);
    const tokens = await d.upload(channelId, accountId, active.map((a) => a.ready), (p) => report(activeUploads, 'uploading', p), (i) => activeUploads[i]!.active);
    const results = new Map<Upload, Result>();
    for (const [i, { upload, ready }] of active.entries()) {
      if (upload.active && tokens[i]) results.set(upload, { file: ready, token: tokens[i]! });
    }
    return results;
  })().catch(() => new Map<Upload, Result>());
  for (const upload of items) {
    upload.done = group.then((results) => (upload.active ? (results.get(upload) ?? null) : null));
  }
}

/**
 * Starts early uploads for a drop sharing one uploadLimit fetch: non-videos batch into one prepareUploads immediately
 * without waiting for video encoding, while each video prepares and uploads independently with per-file error isolation.
 */
export function startDraftUploads(channelId: string, files: readonly SavedDraftFile[]): void {
  const d = deps;
  if (!files.length || !d?.unlocked()) return;
  const accountId = d.accountId();
  const immediate: Upload[] = [];
  const videos: Upload[] = [];
  for (const file of files) {
    const original = { ...file };
    const upload: Upload = { channelId, accountId, original, active: true, abandoned: new AbortController(), claimed: false, phase: 'preparing', progress: 0, done: Promise.resolve(null) };
    uploads.set(unwrap(file), upload);
    if (isVideoFile(file.file)) videos.push(upload);
    else immediate.push(upload);
  }
  const limitPromise = d.uploadLimit?.(channelId);
  // Suppress unhandled rejection if every group catches it on a later tick.
  limitPromise?.catch(() => undefined);
  if (immediate.length) runGroup(d, channelId, accountId, immediate, limitPromise);
  for (const video of videos) runGroup(d, channelId, accountId, [video], limitPromise);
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
