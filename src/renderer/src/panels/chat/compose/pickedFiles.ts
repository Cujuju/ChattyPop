// Options live on the pick itself, so unpicking drops them and reading files cannot misalign them.
import type { FileOptions } from '@shared/compose';
export interface MediaPick extends FileOptions { id: string }
export function pickMedia(picks: readonly MediaPick[], id: string, room: number): MediaPick[] {
  return picks.some((p) => p.id === id) || picks.length >= room
    ? [...picks] : [...picks, { id, description: '', spoiler: false }];
}
export const unpickMedia = (picks: readonly MediaPick[], id: string): MediaPick[] => picks.filter((p) => p.id !== id);
export const setPickOptions = (picks: readonly MediaPick[], id: string, options: FileOptions): MediaPick[] =>
  picks.map((p) => p.id === id ? { id, ...options } : p);
export async function pickedFiles(picks: readonly MediaPick[], read: (id: string) => Promise<File>) {
  const files: ({ file: File } & FileOptions)[] = [];
  for (const { id, description, spoiler } of picks) files.push({ file: await read(id), description, spoiler });
  return files;
}
