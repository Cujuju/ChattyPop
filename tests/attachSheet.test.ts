// The phone attach sheet's contracts: a native feature only with the app's capability, its choices, and picking media.
import { afterEach, describe, expect, it } from 'vitest';
import { DISCORD_FILES_PER_MESSAGE_MAX, SHELL_CAPABILITIES, SHELL_NATIVE_GLOBAL } from '@plugin-sdk/shared';
import { attachChoices, durationText, shellFeatures, togglePick } from '../src/renderer/src/panels/chat/compose/attachChoices';

const global = globalThis as Record<string, unknown>;
const appListing = (...capabilities: string[]): void => void (global[SHELL_NATIVE_GLOBAL] = { capabilities });
afterEach(() => void delete global[SHELL_NATIVE_GLOBAL]);

describe('capability gate', () => {
  it('offers no native feature in a browser (no app global)', () => {
    expect(shellFeatures()).toEqual({ camera: false, photoLibrary: false });
  });

  it('offers no grid to an app build without the photo library', () => {
    appListing(SHELL_CAPABILITIES.camera, SHELL_CAPABILITIES.saveMedia, SHELL_CAPABILITIES.network);
    const c = attachChoices({ ...shellFeatures(), thread: false, poll: false, schedule: false });
    expect(c).toMatchObject({ camera: true, library: false });
  });

  it('offers no camera to an app build without it', () => {
    appListing(SHELL_CAPABILITIES.photoLibrary);
    expect(attachChoices({ ...shellFeatures(), thread: false, poll: false, schedule: false })).toMatchObject({ camera: false, library: true });
  });

  it('offers both to a build listing both', () => {
    appListing(...Object.values(SHELL_CAPABILITIES));
    expect(shellFeatures()).toEqual({ camera: true, photoLibrary: true });
  });
});

describe('the sheet’s actions', () => {
  const none = { camera: false, photoLibrary: false, thread: false, poll: false, schedule: false };

  it('always offers Photos, Files and Apps, through the system pickers and the / menu', () => {
    expect(attachChoices(none).actions).toEqual(['photos', 'files', 'apps']);
  });

  it('offers Thread only where a thread can start, and Poll only where polls can be made, in Discord’s order', () => {
    expect(attachChoices({ ...none, thread: true }).actions).toEqual(['photos', 'files', 'thread', 'apps']);
    expect(attachChoices({ ...none, thread: true, poll: true }).actions).toEqual(['photos', 'files', 'thread', 'apps', 'poll']);
  });

  it('offers Schedule only after account availability and the posting gate allow it', () => {
    expect(attachChoices({ ...none, poll: true }).actions).not.toContain('schedule');
    expect(attachChoices({ ...none, thread: true, poll: true, schedule: true }).actions).toEqual(['photos', 'files', 'thread', 'apps', 'poll', 'schedule']);
  });
});

describe('picking media', () => {
  it('keeps the order picked, and unpicks a picked one', () => {
    let picked = togglePick([], 'a', DISCORD_FILES_PER_MESSAGE_MAX);
    picked = togglePick(picked, 'b', DISCORD_FILES_PER_MESSAGE_MAX);
    expect(picked).toEqual(['a', 'b']);
    expect(togglePick(picked, 'a', DISCORD_FILES_PER_MESSAGE_MAX)).toEqual(['b']);
  });

  it('picks no more than the draft has room for', () => {
    const room = 2;
    expect(togglePick(['a', 'b'], 'c', room)).toEqual(['a', 'b']);
    expect(togglePick([], 'a', 0)).toEqual([]);
  });

  it('shows a video’s length as Photos does', () => {
    expect(durationText(7.4)).toBe('0:07');
    expect(durationText(750)).toBe('12:30');
    expect(durationText(3723)).toBe('1:02:03');
  });
});
