// Saved previews read only the existing, privacy-filtered local Archive API.
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { createMemo, type Accessor } from 'solid-js';
import type { ArchiveMessage } from '@shared/contract';
import type { SavedTarget } from '@shared/savedMessages';
import { api } from '@/api';
import { onAppEvent, onArchiveChange, onMessagePartsChanged, type ArchiveChangeSet } from './events';
import { keyedResource } from './keyedResource';
import { savedMessages } from './savedMessages';

/** A card's archive snapshot, fenced by its target/account/read state and disposed with the card. */
export function createSavedMessagePreview(target: Accessor<SavedTarget>): Accessor<ArchiveMessage | null> {
  const source = createMemo(() => {
    const state = savedMessages(), row = target();
    return state.session && !state.stale
      ? JSON.stringify([state.session, state.revision, state.pageEpoch, row.channelId, row.messageId])
      : false;
  });
  const result = keyedResource(source, async () => {
    const { channelId, messageId } = target();
    const message = await api.core.messageById(messageId).catch(() => null);
    return message?.id === messageId && message.channelId === channelId ? message : null;
  });
  /** Whether `change` can alter the card: names restyle any message; else only its own row or the reply it quotes. */
  const touches = (change: ArchiveChangeSet): boolean => {
    const { channelId, messageId } = target();
    if (change.kinds.has('names') || change.channelIds.has('')) return true; // '' names no channel: any may have changed
    if (!change.channelIds.has(channelId)) return false; // a thread of the channel
    const named = change.messagesChanged(channelId);
    const shown = result();
    if (!named || shown === undefined) return true; // a read on its way may predate the change
    return named.has(messageId) || (!!shown?.replyToId && named.has(shown.replyToId));
  };
  // Only privacy hides the card at once; a reread keeps it drawn until the answer.
  const offs = [
    onAppEvent('privacy-changed', () => void result.invalidate()),
    onArchiveChange({ kinds: ['messages', 'edits', 'deletes', 'reactions', 'polls', 'attachments', 'links', 'names', 'plugin'], scope: () => ({ channelIds: [target().channelId] }) }, (change) => (touches(change) ? result.refetch() : undefined)),
    onMessagePartsChanged((ids) => { if (ids === null || ids.includes(target().messageId)) void result.refetch(); }),
  ];
  onCleanup(() => offs.forEach((off) => off()));
  return () => result() ?? null;
}
