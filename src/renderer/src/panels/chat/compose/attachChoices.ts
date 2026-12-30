// What the phone's attach sheet offers, from the app's capabilities and the channel, and how its grid picks media.
import { SHELL_CAPABILITIES, shellHas } from '@shared/shell';

/** An action in the sheet's row, in Discord's order. */
export type AttachAction = 'photos' | 'files' | 'thread' | 'apps' | 'poll' | 'schedule';

/** What decides the sheet's choices: the app's native features, the channel, the draft. */
export interface AttachContext {
  /** The app opens the camera itself (`camera` capability). */
  camera: boolean;
  /** The app lists the photo library (`photoLibrary` capability). */
  photoLibrary: boolean;
  /** A thread can start here (a plain text channel). */
  thread: boolean;
  /** Polls can be made here. */
  poll: boolean;
  /** Scheduled sends are enabled for this account and posting is unlocked. */
  schedule: boolean;
}

export interface AttachChoices {
  /** The camera cell, first in the grid. */
  camera: boolean;
  /** Recent photos and videos in the grid. */
  library: boolean;
  actions: AttachAction[];
}

/** The sheet's choices: a native feature only when the app lists it; Photos and Files always, through the system pickers. */
export function attachChoices(c: AttachContext): AttachChoices {
  const actions: AttachAction[] = ['photos', 'files'];
  if (c.thread) actions.push('thread');
  actions.push('apps');
  if (c.poll) actions.push('poll');
  if (c.schedule) actions.push('schedule');
  return { camera: c.camera, library: c.photoLibrary, actions };
}

/** The app's native features as this page's shell lists them; none in a browser or an app build without them. */
export const shellFeatures = (): Pick<AttachContext, 'camera' | 'photoLibrary'> => ({
  camera: shellHas(SHELL_CAPABILITIES.camera),
  photoLibrary: shellHas(SHELL_CAPABILITIES.photoLibrary),
});

/** `picked` with `id` toggled: dropped when picked, else added last while fewer than `room` are picked. */
export function togglePick(picked: readonly string[], id: string, room: number): string[] {
  if (picked.includes(id)) return picked.filter((p) => p !== id);
  return picked.length < room ? [...picked, id] : [...picked];
}

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE;
/** Minutes and seconds each take two digits after the first field, as Photos shows lengths. */
const TIME_FIELD_DIGITS = 2;

/** A video's length as Photos shows it: `0:07`, `12:30`, `1:02:03`. */
export function durationText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / SECONDS_PER_HOUR);
  const m = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const s = String(total % SECONDS_PER_MINUTE).padStart(TIME_FIELD_DIGITS, '0');
  return h ? `${h}:${String(m).padStart(TIME_FIELD_DIGITS, '0')}:${s}` : `${m}:${s}`;
}

/** A library item's name as the grid and file sheet show it; its file name is known only once exported. */
export const assetLabel = (a: { kind: string; duration: number }): string => (a.kind === 'video' ? `Video, ${durationText(a.duration)}` : 'Photo');
