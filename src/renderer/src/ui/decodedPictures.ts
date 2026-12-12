// Pictures this page has decoded, held so an <img> given one later paints it whole on its first frame.

/** Decoded pictures by address; holding each keeps it in the memory cache. Small pictures (emoji) only. */
const pictures = new Map<string, HTMLImageElement>();
const decoding = new Map<string, Promise<boolean>>();

/** `src` is decoded and held. */
export const isDecoded = (src: string | undefined): boolean => !!src && pictures.has(src);

/** Resolves whether `src` decoded (then held); a failure isn't held, so a later call tries again. */
export function decodePicture(src: string | undefined): Promise<boolean> {
  if (!src) return Promise.resolve(false);
  if (pictures.has(src)) return Promise.resolve(true);
  let run = decoding.get(src);
  if (!run) {
    const picture = new Image();
    picture.src = src;
    run = picture
      .decode()
      .then(() => !!pictures.set(src, picture), () => false)
      .finally(() => decoding.delete(src));
    decoding.set(src, run);
  }
  return run;
}

/** Decodes `srcs` once the page is idle: ahead of a view that will show them. */
export function decodeWhenIdle(srcs: readonly string[]): void {
  const run = (): void => srcs.forEach((src) => void decodePicture(src));
  if ('requestIdleCallback' in globalThis) requestIdleCallback(run);
  else setTimeout(run);
}
