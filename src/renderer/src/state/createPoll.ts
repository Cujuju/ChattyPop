// The desktop's open Create Poll windows, one per channel (views/createPoll).
import { createSignal } from 'solid-js';
import { closeWhenLocked } from './posting';
import { raiseWindow } from './windows';

const [channels, setChannels] = createSignal<readonly string[]>([]);
/** Channels with a Create Poll window open, in the order they opened. */
export const createPollChannels = channels;

/** Its FloatingWindow id. */
export const createPollWindowId = (channelId: string): string => `createPoll:${channelId}`;

/** Opens Create Poll for `channelId`, or brings its window to the front. */
export function openCreatePoll(channelId: string): void {
  if (channels().includes(channelId)) raiseWindow(createPollWindowId(channelId));
  else setChannels([...channels(), channelId]);
}

export const closeCreatePoll = (channelId: string): void => void setChannels(channels().filter((id) => id !== channelId));

closeWhenLocked(() => channels().length > 0, () => setChannels([]));
