// Which messages ping the owner, as the Archive highlights them: the rule the sidebar's counts follow (shared/pings.ts).
import { api } from '@/api';
import type { ArchiveMessage } from '@shared/contract';
import { pingsOwner } from '@shared/pings';
import { channelById } from './directory';
import { onArchiveChange } from './events';
import { keyedResource } from './keyedResource';
import { selfId } from './ownMessages';

/** The owner's roles by server; read again as members or roles change. */
const ownRoles = keyedResource(() => selfId(), () => api.core.ownRoles());
onArchiveChange({ kinds: ['names'] }, () => void ownRoles.refetch());

/** Discord highlights it for the owner: it pings them, by @mention, a pinging reply, one of their roles, or @everyone / @here. */
export const mentionsMe = (m: ArchiveMessage): boolean => {
  const guildId = channelById(m.channelId)?.guildId;
  return pingsOwner(m, { id: selfId(), roles: (guildId && ownRoles()?.[guildId]) || [] });
};
