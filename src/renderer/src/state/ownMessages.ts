// The owner's own messages: editing one in place in the Archive (Discord's Edit: which message, its draft, saving it) and deleting one.
import { containedRoot } from '@plugin-sdk/renderer/containment';
import { api } from '@/api';
import { createEffect, createSelector, createSignal, on } from 'solid-js';
import type { ArchiveMessage } from '@shared/contract';
import { archiveChannelId, archiveState, openArchive } from './archive';
import { chatSource } from './chat';
import { failureNotice } from './dialogs';
import { createPushedValue, onAppEvent } from './events';
import { optimisticRows } from './optimistic';
import { closeWhenLocked, postingUnlocked } from './posting';
import { membersVersion } from './mentions';
import { keyedResource, type KeyedResource } from './keyedResource';
import { inPanelWindow } from './ui';
import { errorText } from '@/ui/format';

/** The signed-in Discord user's id; null until main has read it. */
export const selfId = createPushedValue(
  () => api.core.selfId(),
  'self-changed',
  (e) => e.userId,
).value;

interface EditDraft {
  message: ArchiveMessage;
  text: string;
  /** Late saves clear only their original edit sessions. */
  session: number;
  /** Failure from a restored optimistic save, cleared when the owner edits or reopens. */
  error?: string | null;
}
const [draft, setDraft] = createSignal<EditDraft | null>(null);
let sessions = 0;

/** The message being edited, or null. */
export const editingId = (): string | null => draft()?.message.id ?? null;
/** O(1) edit matcher for archive rows; notifies only the row entering or leaving edit mode. */
export const isEditingMessage = containedRoot(() => createSelector<string | null, string>(editingId));
export const editText = (): string => draft()?.text ?? '';
export const editError = (): string | null => draft()?.error ?? null;
/** The open edit's session, or null. */
export const editSession = (): number | null => draft()?.session ?? null;
export const setEditText = (text: string): void => void setDraft((d) => d && { ...d, text, error: null });

/** The owner as the author of their next message in `channelId` (a message on its way shows it); read again as names change. */
export function createOwnAuthor(channelId: () => string | null): KeyedResource<ArchiveMessage['author'] | null> {
  // The target is the channel and the account; a names change rereads the same target, keeping its author shown.
  const author = keyedResource(
    () => {
      const id = channelId(), self = selfId();
      return id !== null && self !== null && JSON.stringify([id, self]);
    },
    (key) => api.core.ownAuthor((JSON.parse(key) as [string, string])[0]),
  );
  createEffect(on(membersVersion, () => void author.refetch(), { defer: true }));
  return author;
}

/** The signed-in Discord user. */
export const isSelf = (userId: string): boolean => selfId() !== null && userId === selfId();
/** The owner's message, still on Discord (a deleted one is kept only in the archive). */
export const canDelete = (m: ArchiveMessage): boolean => isSelf(m.author.id) && m.deletedAt === null;
/** As canDelete, with its text still here to start from (text retention empties it). */
export const canEdit = (m: ArchiveMessage): boolean => canDelete(m) && m.prunedAt === null;

/** The message the delete dialog asks about (DeleteMessageDialog), or null while it is closed. */
const [deleting, setDeleting] = createSignal<ArchiveMessage | null>(null);
export const deletingMessage = deleting;
export const closeDeleteDialog = (): void => void setDeleting(null);
closeWhenLocked(() => deleting() !== null, closeDeleteDialog);

/** The menu's Delete: opens the dialog that asks first; never while posting is locked. */
export function deleteMessage(m: ArchiveMessage): void {
  if (postingUnlocked()) setDeleting(m);
}

/** True when `m` is currently loaded in the Archive view, where an inline editor can reopen on it. */
const shownInArchive = (m: ArchiveMessage): boolean =>
  archiveChannelId() === m.channelId && chatSource() === 'archive' && archiveState.items.some((x) => x.id === m.id);

/**
 * Marks `m` deleted optimistically and deletes it on Discord; rolls back on error (restoring a closed draft if shown, and alerting when `notify` is true).
 */
export async function confirmDelete(m: ArchiveMessage, opts: { notify?: boolean } = {}): Promise<void> {
  const { notify = true } = opts;
  const op = optimisticRows.beginDelete(m.channelId, m.id, Date.now());
  const priorDraft = draft()?.message.id === m.id ? draft() : null;
  if (priorDraft) setDraft(null);
  if (deleting()?.id === m.id) setDeleting(null);
  try {
    await api.discord.deleteMessage({ channelId: m.channelId, messageId: m.id });
    optimisticRows.settleDelete(m.id, op);
  } catch (err) {
    if (optimisticRows.rollbackDelete(m.id, op)) {
      if (priorDraft && draft() === null && shownInArchive(m)) setDraft({ ...priorDraft, session: ++sessions, error: null });
      if (notify) failureNotice("Couldn't delete the message")(err);
    }
    throw err;
  }
}

/** Opens inline editors; other panels first navigate to Archive. Panel windows forward edits to the main window. */
export function startEdit(m: ArchiveMessage): void {
  if (inPanelWindow) return api.showInMainWindow(m.channelId, m.id, { compose: 'edit' });
  // The editor is drawn in the message's row, so the Archive must show the channel with the message loaded.
  const shown = archiveChannelId() === m.channelId && chatSource() === 'archive' && archiveState.items.some((x) => x.id === m.id);
  if (!shown) void openArchive(m.channelId, m.id);
  setDraft({ message: m, text: m.content, session: ++sessions });
}

export const cancelEdit = (): void => void setDraft(null);

/** The owner's newest editable message loaded in the channel (Discord's Up arrow in an empty composer). */
export function lastEditable(channelId: string): ArchiveMessage | null {
  const items = archiveState.items;
  for (let i = items.length - 1; i >= 0; i--) {
    const m = items[i]!;
    if (m.channelId === channelId && canEdit(m)) return m;
  }
  return null;
}

/** Closes the editor and shows the edited text immediately; rolls back, restores the draft (if none opened) and surfaces errors on failure. */
export async function saveEdit(): Promise<void> {
  const d = draft();
  if (!d) return;
  const m = d.message;
  if (d.text === m.content) {
    if (draft()?.session === d.session) setDraft(null);
    return;
  }
  // Discord refuses an empty message: ask to delete it instead. Declining leaves the editor open.
  if (!d.text.trim() && !m.attachments.length && !m.stickers.length) return deleteMessage(m);
  const op = optimisticRows.beginEdit(m.channelId, m.id, d.text, m.editedTs ?? Date.now());
  if (draft()?.session === d.session) setDraft(null);
  try {
    await api.discord.edit({ channelId: m.channelId, messageId: m.id, text: d.text });
    optimisticRows.settleEdit(m.id, op);
  } catch (err) {
    if (optimisticRows.rollbackEdit(m.id, op)) {
      if (draft() === null && shownInArchive(m)) setDraft({ message: m, text: d.text, session: ++sessions, error: errorText(err) });
      else failureNotice("Couldn't edit the message")(err);
    }
    throw err;
  }
}

/** A panel window's Edit, handed over: the Archive shows the message (alerts.ts), and its editor opens; ignored while posting is locked. */
onAppEvent('open-message', async (e) => {
  if (e.compose !== 'edit' || !e.messageId || !postingUnlocked()) return;
  const m = await api.core.messageById(e.messageId);
  if (m && canEdit(m) && postingUnlocked()) startEdit(m);
});
