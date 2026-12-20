import type { ArchiveEmoji, MessagePageQuery, MessageWindow, PersonProfile } from '@shared/contract';
import type { UsedEmoji } from '@shared/compose';
import type { UsedCommand } from '@shared/commands';
import type { SavedChannelAccess } from '@shared/savedMessages';
import type { SyncState } from '@shared/contract';
import type { DirectoryRead } from '../reads/protocol';
import type { Db } from '../db';
import { archiveReadFence, readHost } from '../reads/archiveReads';
import { decorateMessagesAsync, type MessageSnapshot } from './messageDecorations';

/** Interactive host reads use the same cancellable helper lane as visible plugin reads. */
export const ownReactionsAsync = (db: Db, limit: number, signal?: AbortSignal): Promise<ArchiveEmoji[]> =>
  readHost(db, { kind: 'ownReactions', limit }, signal, 'interactive');

export const ownEmojiAsync = (db: Db, authorId: string, limit: number, signal?: AbortSignal): Promise<UsedEmoji[]> =>
  readHost(db, { kind: 'ownEmoji', authorId, limit }, signal, 'interactive');

export const ownCommandsAsync = (db: Db, userId: string, limit: number, signal?: AbortSignal): Promise<UsedCommand[]> =>
  readHost(db, { kind: 'ownCommands', userId, limit }, signal, 'interactive');

export const savedWritableChannelsAsync = (db: Db, accountId: string, signal?: AbortSignal): Promise<SavedChannelAccess[]> =>
  readHost(db, { kind: 'savedWritableChannels', accountId }, signal, 'interactive');

export async function syncStateAsync(db: Db, channelId: string, signal?: AbortSignal): Promise<SyncState> {
  const [state] = await readHost<SyncState>(db, { kind: 'syncState', channelId }, signal, 'interactive');
  return state!;
}

export async function personProfileAsync(db: Db, userId: string, signal?: AbortSignal): Promise<PersonProfile | null> {
  const [profile] = await readHost<PersonProfile | null>(db, { kind: 'personProfile', userId }, signal, 'interactive');
  return profile ?? null;
}

export async function messagePageAsync(db: Db, query: MessagePageQuery, signal?: AbortSignal) {
  const fence = archiveReadFence(db);
  const [snapshot] = await readHost<MessageSnapshot>(db, { kind: 'messagePage', query }, signal, 'interactive');
  signal?.throwIfAborted();
  return decorateMessagesAsync(snapshot!, () => { signal?.throwIfAborted(); fence(); return true; });
}

export async function messageWindowAsync(db: Db, query: MessagePageQuery, signal?: AbortSignal, directory?: DirectoryRead): Promise<MessageWindow> {
  const fence = archiveReadFence(db);
  type WindowSnapshot = Omit<MessageWindow, 'items'> & { snapshot: MessageSnapshot };
  const [result] = await readHost<WindowSnapshot>(db, { kind: 'messageWindow', query, directory }, signal, 'interactive');
  signal?.throwIfAborted();
  const { snapshot, ...window } = result!;
  const items = await decorateMessagesAsync(snapshot, () => { signal?.throwIfAborted(); fence(); return true; });
  return { ...window, items };
}
