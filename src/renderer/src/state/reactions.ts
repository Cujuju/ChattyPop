// The owner's reactions: joining in on (or taking back) a message's reaction, and the picker that adds a new one.
import { containedRoot } from '@plugin-sdk/renderer/containment';
import { api } from '@/api';
import { createResource, createSignal, untrack } from 'solid-js';
import type { UsedEmoji } from '@shared/compose';
import type { ArchiveEmoji, ArchiveMessage } from '@shared/contract';
import { normalizeUnicodeReaction } from '@shared/discord';
import { failureNotice } from './dialogs';
import { onAppEvent } from './events';
import { optimisticRows, reactionKey } from './optimistic';

/** A picked or often-used emoji as a reaction (id null: Unicode, its text the name). */
export const asReaction = (e: UsedEmoji): ArchiveEmoji => ('unicode' in e ? { id: null, name: normalizeUnicodeReaction(e.unicode), animated: false } : { id: e.custom.id, name: e.custom.name, animated: e.custom.animated });

/** The owner's most-used reactions fetched: enough to fill a quick-reaction row after dropping ones unusable in a channel. */
const OWN_REACTIONS_MAX = 24;
/** Fetched once first wanted (wantOwnReactions), then again after each reaction the owner adds. */
const [ownReactionsWanted, setOwnReactionsWanted] = createSignal(0);
export const [ownReactions] = containedRoot(() => createResource(
  () => ownReactionsWanted() || null,
  () => api.core.ownReactions(OWN_REACTIONS_MAX),
));
export const wantOwnReactions = (): void => {
  if (!untrack(ownReactionsWanted)) setOwnReactionsWanted(1);
};
const refreshOwnReactions = (): void => {
  const n = untrack(ownReactionsWanted);
  if (n) setOwnReactionsWanted(n + 1);
};
// Counted over visible messages only: a server hidden since must not keep its emoji in the ranking.
onAppEvent('privacy-changed', refreshOwnReactions);

/** Whether `m` carries the owner's reaction with `emoji`. */
export const reactedWith = (m: ArchiveMessage, emoji: ArchiveEmoji): boolean =>
  m.reactions.some((r) => r.me && (emoji.id ? r.emoji.id === emoji.id : !r.emoji.id && normalizeUnicodeReaction(r.emoji.name) === normalizeUnicodeReaction(emoji.name)));

/** Discord takes no reactions on a deleted message. */
export const canReact = (m: ArchiveMessage): boolean => m.deletedAt === null;

/** Serializes rapid toggles of the same (message, emoji) so Discord receives them in click order. */
const reactionQueues = new Map<string, Promise<void>>();

/** Toggles owner reactions optimistically; main emits live archive-changed on success, and errors roll back and alert. */
export function react(m: ArchiveMessage, emoji: ArchiveEmoji, add: boolean): void {
  const queueKey = `${m.id}:${reactionKey(emoji)}`;
  const op = optimisticRows.beginReaction(m.channelId, m.id, emoji, add);
  const previous = reactionQueues.get(queueKey);
  const start = previous ? previous.catch(() => undefined) : Promise.resolve();
  const next = start
    .then(() => api.discord.react({ channelId: m.channelId, messageId: m.id, emoji, add }))
    .then(() => {
      if (add) refreshOwnReactions();
      optimisticRows.settleReaction(m.id, emoji, op);
    })
    .catch((err) => {
      if (optimisticRows.rollbackReaction(m.id, emoji, op)) {
        failureNotice(`Couldn't ${add ? 'add' : 'remove'} the reaction`)(err);
      }
    })
    .finally(() => {
      if (reactionQueues.get(queueKey) === next) reactionQueues.delete(queueKey);
    });
  reactionQueues.set(queueKey, next);
}

/** The reaction picker: which message, opened at this point (the pointer, or the long press). */
export interface ReactionPickerState {
  message: ArchiveMessage;
  x: number;
  y: number;
}
export const [reactionPicker, setReactionPicker] = createSignal<ReactionPickerState | null>(null);
export const openReactionPicker = (message: ArchiveMessage, x: number, y: number): void => void setReactionPicker({ message, x, y });
export const closeReactionPicker = (): void => void setReactionPicker(null);
