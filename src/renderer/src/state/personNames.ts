// Batches name reads per place/person. Name events refresh cached values; privacy changes clear them. A name whose read was lost is asked for again at the next of these, or once the desktop is back.
import { DESKTOP_CONNECTED_EVENT, DesktopUnreachableError } from '@shared/desktopConnection';
import { createStore, reportFailure } from '@plugin-sdk/renderer/containment';
import { reconcile } from 'solid-js/store';
import type { PersonName } from '@shared/contract';
import { api } from '@/api';
import { onAppEvent, onArchiveChange } from './events';

/** No place: the name with no server context. */
const NO_PLACE = '';
const keyOf = (userId: string, channelId: string | null): string => `${channelId ?? NO_PLACE}:${userId}`;

/** Per person and place: their name, null when core doesn't know them; absent until asked. */
const [names, setNames] = createStore<Record<string, PersonName | null>>({});
/** Waiting for the next read, per place. */
const queued = new Map<string, Set<string>>();
/** Asked for in reads that failed, per place: no name shows, so no view asks again by itself. */
const lost = new Map<string, Set<string>>();
/** Bumped by a privacy change: an answer asked for before it is dropped and read again. */
let generation = 0;
/** Bumped when the desktop is reachable again: a read begun before may still fail. */
let connection = 0;

function addIds(to: Map<string, Set<string>>, place: string, userIds: Iterable<string>): void {
  const ids = to.get(place) ?? new Set<string>();
  for (const id of userIds) ids.add(id);
  to.set(place, ids);
}

function ask(channelId: string | null, userIds: Iterable<string>): void {
  const wasEmpty = queued.size === 0;
  addIds(queued, channelId ?? NO_PLACE, userIds);
  if (wasEmpty) queueMicrotask(flush);
}

function flush(): void {
  const asked = generation;
  const startedOn = connection;
  for (const [place, ids] of queued) {
    const channelId = place === NO_PLACE ? null : place;
    void api.core.personNames([...ids], channelId).then((found) => {
      if (asked !== generation) return ask(channelId, ids);
      const byId = new Map(found.map((n) => [n.id, n]));
      setNames(Object.fromEntries([...ids].map((id) => [keyOf(id, channelId), byId.get(id) ?? null])));
    }, (error: unknown) => {
      // Lost with the connection: no fault of the page, and each reconnect could add one to its few error reports.
      if (!(error instanceof DesktopUnreachableError)) reportFailure(error);
      if (asked !== generation || startedOn !== connection) ask(channelId, ids);
      else addIds(lost, place, ids);
    });
  }
  queued.clear();
}

function askLost(): void {
  const again = [...lost];
  lost.clear();
  for (const [place, ids] of again) ask(place === NO_PLACE ? null : place, ids);
}

/** Every person and place read or lost so far, asked for again. */
function askAgain(): void {
  askLost();
  const byPlace = new Map<string | null, string[]>();
  for (const key of Object.keys(names)) {
    const at = key.lastIndexOf(':');
    const place = key.slice(0, at) || null;
    byPlace.set(place, [...(byPlace.get(place) ?? []), key.slice(at + 1)]);
  }
  byPlace.forEach((ids, channelId) => ask(channelId, ids));
}

onArchiveChange({ kinds: ['names'] }, askAgain);
// Cleared at once: names still shown read again (personName asks for what it lacks).
onAppEvent('privacy-changed', () => {
  generation++;
  setNames(reconcile({}));
  askLost();
});
if (typeof window !== 'undefined') window.addEventListener?.(DESKTOP_CONNECTED_EVENT, () => {
  connection++;
  askLost();
});

/**
 * How `userId`'s name shows in `channelId` (null: no place); undefined while it loads, null when core doesn't know them.
 * Reactive: follows renames, role and style changes, and privacy mode.
 */
export function personName(userId: string, channelId: string | null): PersonName | null | undefined {
  const key = keyOf(userId, channelId);
  const name = names[key];
  if (name === undefined && !queued.get(channelId ?? NO_PLACE)?.has(userId)) ask(channelId, [userId]);
  return name;
}
