// The preload's role in the main window's skeleton (skeleton.html): its window buttons' calls, and nothing else.
import { contextBridge } from 'electron';
import { SKELETON_CONTROLS_GLOBAL, SKELETON_PAGE_ARG } from '@shared/splash.mjs';
import { windowControls } from './windowControls';

/** Whether this page is the skeleton (its additionalArguments). */
export const isSkeletonPage = (argv: readonly string[]): boolean => argv.includes(SKELETON_PAGE_ARG);

export const exposeSkeleton = (): void => contextBridge.exposeInMainWorld(SKELETON_CONTROLS_GLOBAL, windowControls());
