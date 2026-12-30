import { describe, expect, it } from 'vitest';
import { pickMedia, unpickMedia, setPickOptions, pickedFiles } from '../src/renderer/src/panels/chat/compose/pickedFiles';

describe('picked file options', () => {
  it('defaults new picks, preserves existing options on a long press, and respects room', () => {
    const first = pickMedia([], 'a', 1);
    expect(first).toEqual([{ id: 'a', description: '', spoiler: false }]);
    const changed = setPickOptions(first, 'a', { description: 'A bird', spoiler: true });
    expect(pickMedia(changed, 'a', 1)).toEqual(changed);
    expect(pickMedia(changed, 'b', 1)).toEqual(changed);
    expect(pickMedia([], 'a', 0)).toEqual([]);
  });

  it('unpick removes that asset’s options; repicking starts fresh', () => {
    const picked = setPickOptions(pickMedia(pickMedia([], 'a', 2), 'b', 2), 'a', { description: 'A bird', spoiler: true });
    expect(unpickMedia(picked, 'a')).toEqual([{ id: 'b', description: '', spoiler: false }]);
    expect(pickMedia(unpickMedia(picked, 'a'), 'a', 2).at(-1)).toEqual({ id: 'a', description: '', spoiler: false });
    expect(setPickOptions([], 'a', { description: 'Never picked', spoiler: true })).toEqual([]);
  });

  it('hands Add/Send file entries with options in pick order, even after an unpick', async () => {
    const files = { a: new File(['a'], 'a.jpg'), b: new File(['b'], 'b.jpg'), c: new File(['c'], 'c.jpg') };
    let picks = pickMedia(pickMedia([], 'a', 3), 'b', 3);
    picks = setPickOptions(picks, 'b', { description: 'B', spoiler: true });
    picks = pickMedia(unpickMedia(picks, 'a'), 'c', 3);
    const read: string[] = [];
    const attached = await pickedFiles(picks, async (id) => { read.push(id); return files[id as keyof typeof files]; });
    expect(read).toEqual(['b', 'c']);
    expect(attached).toEqual([
      { file: files.b, description: 'B', spoiler: true },
      { file: files.c, description: '', spoiler: false },
    ]);
  });

  it('a read failure does not attach a partial selection', async () => {
    const picks = pickMedia(pickMedia([], 'a', 2), 'b', 2);
    await expect(pickedFiles(picks, async (id) => {
      if (id === 'b') throw new Error('unavailable');
      return new File(['a'], 'a.jpg');
    })).rejects.toThrow('unavailable');
  });
});
