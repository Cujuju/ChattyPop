// The attach sheet's view of the phone's Photos library: access (asked on first open), recent items page by page, and
// reloads when the readable library changes (after Manage).
import { manageLimitedPhotos, onPhotoLibraryChange, photoAccess, recentPhotos, requestPhotoAccess, type PhotoAccess, type PhotoAsset } from '@/phone/photoLibrary';
import { errorText } from '@/ui/format';
import { batchWrites, onCleanup } from '@plugin-sdk/renderer/containment';
import { SHELL_PHOTOS_PAGE_MAX } from '@shared/shell';
import { createSignal } from 'solid-js';

/**
 * Items asked for first, so the sheet shows at once: the 2.5 rows it opens on (4 a row) and a row and a half to scroll into.
 * The next page waits for visible thumbnails to paint or for scrolling.
 */
const FIRST_PAGE = 16;
/** The sheet opens over three rows of four thumbnails, including its partly covered row. */
export const FIRST_VISIBLE_THUMBS = 12;

/** Whether this access lets the grid list anything. */
export const canList = (a: PhotoAccess | null): boolean => a === 'full' || a === 'limited';

/** Library state for one open sheet; call only when the app lists the photo library. */
export function createMediaLibrary() {
  const [access, setAccess] = createSignal<PhotoAccess | null>(null);
  const [assets, setAssets] = createSignal<PhotoAsset[]>([]);
  const [total, setTotal] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  let loading = false;
  /** Bumped by each reload, so a page asked for before it is dropped. */
  let generation = 0;
  let disposed = false;
  let firstPaintRequested = false;
  let paintFrame = 0;

  const more = async (limit = SHELL_PHOTOS_PAGE_MAX): Promise<void> => {
    if (disposed || loading || !canList(access()) || (assets().length && assets().length >= total())) return;
    loading = true;
    const asked = generation;
    try {
      const page = await recentPhotos(assets().length, limit);
      if (asked !== generation) return;
      if (limit === FIRST_PAGE) performance.mark('cp:sheet:first-page-reply');
      setAssets((list) => [...list, ...page.assets]);
      setTotal(page.total);
    } catch (err) {
      if (asked === generation) setError(errorText(err));
    } finally {
      if (asked === generation) loading = false;
    }
  };

  // Reload keeps existing asset objects, preserving their cells and loaded thumbnails.
  const reload = async (): Promise<void> => {
    const asked = ++generation;
    cancelAnimationFrame(paintFrame);
    firstPaintRequested = false;
    loading = true;
    try {
      const now = await photoAccess();
      if (asked !== generation) return;
      performance.mark('cp:sheet:access-reply');
      const page = canList(now) ? await recentPhotos(0, FIRST_PAGE) : { assets: [], total: 0 };
      if (asked !== generation) return;
      if (canList(now)) performance.mark('cp:sheet:first-page-reply');
      const shown = new Map(assets().map((a) => [a.id, a]));
      batchWrites(() => {
        setAccess(now);
        setAssets(page.assets.map((a) => shown.get(a.id) ?? a));
        setTotal(page.total);
        setError(null);
      });
    } catch (err) {
      if (asked === generation) setError(errorText(err));
    } finally {
      if (asked === generation) loading = false;
    }
  };

  // First open asks iOS for access (it prompts once); a later open reads what the owner gave.
  void (async () => {
    const asked = generation;
    try {
      const now = await photoAccess();
      const granted = now === 'undetermined' ? await requestPhotoAccess() : now;
      if (asked !== generation) return;
      performance.mark('cp:sheet:access-reply');
      setAccess(granted);
    } catch (err) {
      if (asked === generation) setError(errorText(err));
      return;
    }
    await more(FIRST_PAGE);
  })();
  onCleanup(onPhotoLibraryChange(() => void reload()));
  onCleanup(() => {
    disposed = true;
    generation++;
    cancelAnimationFrame(paintFrame);
  });

  /** Limited access: iOS's picker for which photos the app may read; the change event then reloads. */
  const manage = async (): Promise<void> => {
    try {
      setAccess(await manageLimitedPhotos());
    } catch (err) {
      setError(errorText(err));
    }
  };

  /** Visible thumbnails settled; cross a paint boundary before building more cells. Scrolling may request more sooner. */
  const firstPaint = (): void => {
    if (disposed || firstPaintRequested) return;
    firstPaintRequested = true;
    const asked = generation;
    // The first frame precedes paint; the second follows it, even when image loads arrive together.
    paintFrame = requestAnimationFrame(() => {
      paintFrame = requestAnimationFrame(() => {
        if (asked === generation) void more();
      });
    });
  };
  return { access, assets, error, more, firstPaint, manage };
}

export type MediaLibrary = ReturnType<typeof createMediaLibrary>;
