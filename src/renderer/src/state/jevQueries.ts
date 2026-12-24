import { keptRead } from '@plugin-sdk/renderer/keptRead';
import { api } from '@/api';
import type { JevQueryOverrides, JevRerunRequest, JevRerunResult } from '@shared/jevQueries';
import { SETTINGS_KEYS } from '@shared/settings';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { onAppEvent } from './events';

const core = api.core;

/** The owner's edits to built-in Jev queries (Settings → Jev → Queries), by query id. */
export const jevQueryOverrides = keptRead<JevQueryOverrides>(() => core.jevQueryOverrides(), {});

onAppEvent('setting-changed', (e) => {
  if (e.key === SETTINGS_KEYS.jevQueries) void jevQueryOverrides.refetch();
});

/** Saves an edit (null = back to the default); throws with the reason when the app can't use it, or can't read it back: the list then shows the old one. */
export async function saveJevQuery(id: string, q: CustomJevQuestion | null): Promise<void> {
  await core.setJevQuery(id, q);
  await jevQueryOverrides.refetch();
  if (jevQueryOverrides.failure) throw new Error(`Saved, but couldn't read it back: ${jevQueryOverrides.failure}`);
}

export const jevRerunCount = (req: JevRerunRequest): Promise<number> => core.jevRerunCount(req);
export const jevRerun = (req: JevRerunRequest): Promise<JevRerunResult> => core.jevRerun(req);
