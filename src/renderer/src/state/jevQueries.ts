import { keptRead } from '@plugin-sdk/renderer/keptRead';
import { api } from '@/api';
import { createSignal, type Setter } from 'solid-js';
import { effectiveJevQuery, jevQueryDef, type JevQueryDef, type JevQueryOverrides, type JevRerunRequest, type JevRerunResult } from '@shared/jevQueries';
import { SETTINGS_KEYS } from '@shared/settings';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { onAppEvent } from './events';

const core = api.core;

const [overrides, setOverrides] = createSignal<JevQueryOverrides>({});
/** The owner's edits to built-in Jev queries (Settings → Jev → Queries), by query id. */
export const jevQueryOverrides = keptRead<JevQueryOverrides>(() => core.jevQueryOverrides(), {}, () => [overrides, setAnswer as Setter<JevQueryOverrides | undefined>]);

onAppEvent('setting-changed', (e) => {
  if (e.key === SETTINGS_KEYS.jevQueries) void jevQueryOverrides.refetch();
});

/** Queries with a save under way, whichever editor began it. */
const [saving, setSaving] = createSignal<ReadonlySet<string>>(new Set());
/** Queries whose saved wording isn't known: a save is under way, or it failed (its reply may be lost, not the save) and nothing was read since. */
const unconfirmed = new Set<string>();
export const jevQuerySaving = (id: string): boolean => saving().has(id);

/** Saves an edit (null = back to the default) and drops the draft it began with; throws the reason when the app can't use it or can't read the edits again. */
export async function saveJevQuery(id: string, q: CustomJevQuestion | null): Promise<void> {
  const sent = drafts()[id];
  setSaving(new Set([...saving(), id]));
  unconfirmed.add(id);
  try {
    await core.setJevQuery(id, q);
  } catch (error) {
    void jevQueryOverrides.refetch();
    throw error;
  } finally {
    setSaving(new Set([...saving()].filter((other) => other !== id)));
  }
  const { [id]: _replaced, ...others } = overrides();
  setOverrides(q ? { ...others, [id]: q } : others); // stored: true even if the read below is lost
  unconfirmed.delete(id);
  if (drafts()[id] === sent) dropDrafts([id]); // each edit sets a new object, so later wording stays
  dropSavedDrafts();
  await jevQueryOverrides.refetch();
  if (jevQueryOverrides.failure) throw new Error(`Saved, but couldn't read it back: ${jevQueryOverrides.failure}`);
}

export const sameJevQuestion = (a: CustomJevQuestion, b: CustomJevQuestion): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Unsaved wording by query id. Kept while this window runs, so leaving the editor doesn't drop it. */
const [drafts, setDrafts] = createSignal<Readonly<Record<string, CustomJevQuestion | undefined>>>({});
export const jevQueryDraft = (id: string): CustomJevQuestion | undefined => drafts()[id];
/** Keeps `q` as the query's unsaved wording, unless that is what is saved; undefined drops it. */
export function setJevQueryDraft(id: string, q: CustomJevQuestion | undefined): void {
  if (!q) return dropDrafts([id]);
  setDrafts({ ...drafts(), [id]: q });
  dropSavedDrafts();
}
function dropDrafts(ids: string[]): void {
  if (ids.some((id) => id in drafts())) setDrafts(Object.fromEntries(Object.entries(drafts()).filter(([id]) => !ids.includes(id))));
}
/** Whether the query's draft differs from what is saved. Reactive. */
export const jevQueryUnsaved = (d: JevQueryDef): boolean => {
  const draft = jevQueryDraft(d.id);
  return draft !== undefined && !sameJevQuestion(draft, effectiveJevQuery(d, jevQueryOverrides()));
};

/** A draft known to equal what is saved is no draft: kept, it would hide wording saved elsewhere later. */
function dropSavedDrafts(): void {
  dropDrafts(Object.keys(drafts()).filter((id) => !unconfirmed.has(id) && !jevQueryUnsaved(jevQueryDef(id)!)));
}
/** Takes an answer read from core: it confirms every query with no save under way. */
function setAnswer(answer: () => JevQueryOverrides): JevQueryOverrides {
  const read = setOverrides(answer);
  for (const id of unconfirmed) if (!saving().has(id)) unconfirmed.delete(id);
  dropSavedDrafts();
  return read;
}

export const jevRerunCount = (req: JevRerunRequest): Promise<number> => core.jevRerunCount(req);
export const jevRerun = (req: JevRerunRequest): Promise<JevRerunResult> => core.jevRerun(req);
