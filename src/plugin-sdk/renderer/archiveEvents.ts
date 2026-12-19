import { DESKTOP_CONNECTED_EVENT } from '@shared/desktopConnection';
import { withCallOptions } from './call';
import { createComputed, untrack } from 'solid-js';
import { onAppEvent, ARCHIVE_REFRESH_DEBOUNCE_MS } from './appEvents';
import { containedRoot, onCleanup, ownedOrContained, reportFailure } from './containment';
import { archiveGuild } from './archiveScope';
import { createArchiveGate } from './archiveGate';
import type { ArchiveChangeSet, ArchiveDeps } from './archiveChangeSet';

export type { ArchiveChangeSet, ArchiveDeps } from './archiveChangeSet';
export type { ArchiveChange, ArchiveChangeKind } from '@shared/contract';

/** Subscribes to matching changes with visibility gating, cancellation and one merged rerun. Returns an idempotent disposer. */
export function onArchiveChange(deps: ArchiveDeps, fn: (change: ArchiveChangeSet, signal: AbortSignal) => unknown): () => void {
  return ownedOrContained(() => {
    const dispose = containedRoot((end) => {
      const gate = createArchiveGate(deps, (change, signal) => untrack(() => withCallOptions({ signal, priority: deps.shown?.() === false ? 'background' : 'interactive' }, () => fn(change, signal))), archiveGuild, ARCHIVE_REFRESH_DEBOUNCE_MS, reportFailure);
      if (deps.liveDelayMs !== undefined && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener(DESKTOP_CONNECTED_EVENT, gate.reconnected);
        onCleanup(() => window.removeEventListener(DESKTOP_CONNECTED_EVENT, gate.reconnected));
      }
      const off = onAppEvent('archive-changed', (change) => untrack(() => gate.accept(change)));
      createComputed(() => { deps.shown?.(); untrack(() => gate.visibilityChanged()); });
      onCleanup(() => { off(); gate.dispose(); });
      return end;
    });
    onCleanup(dispose);
    return dispose;
  });
}
