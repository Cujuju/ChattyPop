// state/outbox.ts bundled with one client Solid runtime, so its effects track the queue as in a window (vitest's Solid stores never track).
import { vi } from 'vitest';
import type { ArchiveMessage } from '@shared/contract';
import type { OwnerSend, PostedOwnerMessage } from '@shared/compose';
import type { Outgoing, OutboxJob, OutboxRecord } from '../src/renderer/src/state/outboxQueue';
import { buildContainment } from './containmentBuild';

export interface OutboxWindow {
  enqueue(job: OutboxJob<null>): void;
  outgoing(channelId: string): Outgoing[];
  /** What the loaded Archive window holds. */
  reconcile(rows: readonly ArchiveMessage[]): void;
  unlock(on: boolean): void;
  unreachable(): Error;
  /** The browser says it is back online. */
  online(): void;
  /** The desktop's answers; the test sets them. */
  desktop: { send(m: OwnerSend): Promise<PostedOwnerMessage>; uploadLimit(): Promise<number> };
  /** Stored values by key, and every key removed. */
  storage: { values: Map<string, unknown>; removed: string[] };
}
export type SavedRecord = OutboxRecord<null>;

export async function outboxWindow(): Promise<OutboxWindow> {
  vi.stubGlobal('window', new EventTarget());
  // No Web Locks: saved queues are taken over directly on the first unlock.
  vi.stubGlobal('navigator', {});
  return buildContainment<OutboxWindow>(
    `
    import { DesktopUnreachableError } from '@shared/phone';
    import { sentRows } from '@/state/outboxSent';
    export { enqueue, outgoing } from '@/state/outbox';
    export { desktop } from '@/api';
    export { unlock } from './posting';
    export { storage } from '@/ui/idbStore';
    export const reconcile = sentRows.reconcile;
    export const online = () => void window.dispatchEvent(new Event('online'));
    export const unreachable = () => new DesktopUnreachableError();
    `,
    {
      'virtual:bundled-plugins/shared': 'export default []; export const catalog = null;',
      'virtual:installed-plugins/shared': 'export default [];',
      '@/api': `
        export const desktop = {};
        export const api = { discord: { send: (m) => desktop.send(m), uploadLimit: () => desktop.uploadLimit() } };`,
      './posting': `
        import { createSignal } from 'solid-js';
        const [on, setOn] = createSignal(false);
        export const postingUnlocked = on;
        export const unlock = (value) => void setOn(value);`,
      './ownMessages': 'export const selfId = () => null;',
      './drafts': 'export const restoreDraft = () => false;',
      './uploadPrep': 'export const prepareFiles = async (files) => files;',
      '@/ui/format': 'export const errorText = (e) => e.message;',
      '@/ui/idbStore': `
        export const storage = { values: new Map(), removed: [] };
        export const idbSet = (key, value) => {
          if (value !== undefined) return void storage.values.set(key, value);
          storage.values.delete(key);
          storage.removed.push(key);
        };
        export const idbGet = async (key) => storage.values.get(key);
        export const idbEntries = async (prefix) => [...storage.values].filter(([key]) => key.startsWith(prefix));
        export const whenWritten = async () => undefined;`,
    },
  );
}
