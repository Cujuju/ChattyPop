// A long list's pictures show only once decoded: a failure must say so, and is asked for again later.
import { describe, expect, it, vi } from 'vitest';

/** Addresses whose picture decodes; any other fails, as a missing emoji (404) does. */
const loadable = new Set(['cp-media://emoji/1.webp']);
const made: string[] = [];
vi.stubGlobal(
  'Image',
  class {
    src = '';
    decode(): Promise<void> {
      made.push(this.src);
      return loadable.has(this.src) ? Promise.resolve() : Promise.reject(new Error('EncodingError'));
    }
  },
);
// A variable path keeps the renderer module out of the node type-check.
const picturesPath = '../src/renderer/src/ui/decodedPictures';
const { decodePicture, isDecoded } = (await import(picturesPath)) as {
  decodePicture(src: string | undefined): Promise<boolean>;
  isDecoded(src: string | undefined): boolean;
};

describe('decoded pictures', () => {
  it('holds a decoded picture and decodes it once', async () => {
    expect(await decodePicture('cp-media://emoji/1.webp')).toBe(true);
    expect(isDecoded('cp-media://emoji/1.webp')).toBe(true);
    expect(await decodePicture('cp-media://emoji/1.webp')).toBe(true);
    expect(made.filter((s) => s === 'cp-media://emoji/1.webp')).toHaveLength(1);
  });

  it('says a picture failed, holds nothing, and tries again when asked again', async () => {
    expect(await decodePicture('cp-media://emoji/2.webp')).toBe(false);
    expect(isDecoded('cp-media://emoji/2.webp')).toBe(false);
    expect(await decodePicture('cp-media://emoji/2.webp')).toBe(false);
    expect(made.filter((s) => s === 'cp-media://emoji/2.webp')).toHaveLength(2);
  });

  it('has nothing to show without an address', async () => {
    expect(await decodePicture(undefined)).toBe(false);
    expect(isDecoded(undefined)).toBe(false);
  });
});
