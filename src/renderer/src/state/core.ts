import { keptRead } from '@plugin-sdk/renderer/keptRead';
import { api } from '@/api';
import { onAppEvent, onArchiveChange } from './events';

/** Storage health from the core process; refreshed whenever the archive changes (events are coalesced in core). */
export const coreStatus = keptRead(() => api.core.status());

onArchiveChange({ kinds: ['messages', 'edits', 'deletes', 'attachments', 'disk', 'channels'] }, () => coreStatus.refetch());
onAppEvent('status-changed', () => void coreStatus.refetch());
