// Wave 2 renderer contracts: targeted open-channel refreshes, optimistic interaction overlays, and directory coalescing.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEvent, ArchiveEmoji, ArchiveMessage, DirectoryGuild, MessagePageQuery, MessageWindow } from '@shared/contract';
import { DM_GUILD_ID } from '@shared/discord';
import { postedArchiveMessage } from '@shared/postedMessage';
import { acceptedMessage } from './postedMessageFixture';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);

const CHANNEL = '200000000000000001';
const SELF = '900000000000000001';
const THUMBS_UP: ArchiveEmoji = { id: null, name: '👍', animated: false };
const STAR: ArchiveEmoji = { id: null, name: '⭐\uFE0F', animated: false };

const env = vi.hoisted(() => ({
  rows: [] as ArchiveMessage[],
  page: vi.fn<(q: MessagePageQuery) => Promise<ArchiveMessage[]>>(),
  reread: vi.fn<(ids: string[]) => Promise<ArchiveMessage[]>>(),
  react: vi.fn<(r: unknown) => Promise<void>>(),
  edit: vi.fn<(e: unknown) => Promise<void>>(),
  deleteMessage: vi.fn<(m: unknown) => Promise<void>>(),
  votePoll: vi.fn<(v: unknown) => Promise<void>>(),
  ownReactions: vi.fn<() => Promise<ArchiveEmoji[]>>(),
  directory: vi.fn<() => Promise<DirectoryGuild[]>>(),
  notices: [] as { title: string; err: unknown }[],
  listeners: new Map<string, ((e: AppEvent) => unknown)[]>(),
}));

vi.mock('@/api', () => ({
  api: {
    core: {
      messagePage: env.page,
      messageWindow: async (): Promise<MessageWindow> => ({ items: [...env.rows], reachesNewest: true }),
      messagesByIds: env.reread,
      ownReactions: env.ownReactions,
      selfId: async () => SELF,
      directory: env.directory,
    },
    discord: {
      react: env.react,
      edit: env.edit,
      deleteMessage: env.deleteMessage,
      votePoll: env.votePoll,
      shownChannel: async () => null,
    },
  },
}));
vi.mock('../src/renderer/src/state/events', async () => {
  const { archiveListener } = await import('./archiveChangeFixture');
  return {
    onArchiveChange: (
      deps: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveDeps,
      fn: (c: import('../src/plugin-sdk/renderer/archiveChangeSet').ArchiveChangeSet, signal: AbortSignal) => unknown,
    ) => {
      const list = env.listeners.get('archive-changed') ?? [];
      list.push(archiveListener(deps, fn) as never);
      env.listeners.set('archive-changed', list);
    },
    onAppEvent: (type: string, fn: (e: AppEvent) => unknown) => {
      const list = env.listeners.get(type) ?? [];
      list.push(fn);
      env.listeners.set(type, list);
    },
    onMessagePartsChanged: () => {},
    createPushedValue: () => ({ value: () => SELF }),
  };
});
vi.mock('../src/renderer/src/state/dialogs', () => ({
  failureNotice: (title: string) => (err: unknown) => void env.notices.push({ title, err }),
}));
vi.mock('../src/renderer/src/state/ui', () => ({ inCompanion: true, inPanelWindow: false }));
vi.mock('../src/renderer/src/state/chat', () => ({ chatSource: () => 'archive', setChatSource: () => {} }));
vi.mock('../src/renderer/src/state/posting', () => ({ closeWhenLocked: () => {}, postingUnlocked: () => true }));
vi.mock('../src/renderer/src/state/mentions', () => ({ membersVersion: () => 0 }));
vi.mock('@plugin-sdk/renderer/settings', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createSignal } = await import('solid-js');
  return { ...actual, createSetting: (_key: string, initial: unknown) => [...createSignal(initial), { loaded: Promise.resolve() }] };
});

const emit = async (e: AppEvent): Promise<void> => {
  for (const fn of env.listeners.get(e.type) ?? []) await fn(e);
};

// Variable paths keep renderer aliases out of the node type-check.
const archiveMod = '../src/renderer/src/state/archive';
const reactionsMod = '../src/renderer/src/state/reactions';
const ownMod = '../src/renderer/src/state/ownMessages';
const pollsMod = '../src/renderer/src/state/polls';
const optimisticMod = '../src/renderer/src/state/optimistic';
const dirMod = '../src/renderer/src/state/directory';

const archive = (await import(archiveMod)) as {
  archiveState: { items: ArchiveMessage[] };
  openArchive(channelId: string, messageId?: string): Promise<void>;
};
const reactions = (await import(reactionsMod)) as {
  react(m: ArchiveMessage, emoji: ArchiveEmoji, add: boolean): void;
  reactedWith(m: ArchiveMessage, emoji: ArchiveEmoji): boolean;
};
const own = (await import(ownMod)) as {
  startEdit(m: ArchiveMessage): void;
  setEditText(text: string): void;
  saveEdit(): Promise<void>;
  editingId(): string | null;
  editText(): string;
  editError(): string | null;
  deleteMessage(m: ArchiveMessage): void;
  deletingMessage(): ArchiveMessage | null;
  closeDeleteDialog(): void;
  confirmDelete(m: ArchiveMessage, opts?: { notify?: boolean }): Promise<void>;
  cancelEdit(): void;
};
const polls = (await import(pollsMod)) as {
  votePoll(m: ArchiveMessage, answerIds: number[]): Promise<void>;
};
const { optimisticRows } = (await import(optimisticMod)) as {
  optimisticRows: { clear(): void };
};
await import(dirMod);

const base = postedArchiveMessage(
  acceptedMessage({ channelId: CHANNEL, text: '', nonce: '0', files: [], replyTo: null, stickerId: null, gif: null }).message,
  '0',
);
const msg = (id: string, extra: Partial<ArchiveMessage> = {}): ArchiveMessage => ({
  ...base,
  id,
  ts: Number(id),
  content: `msg ${id}`,
  author: { ...base.author, id: SELF },
  ...extra,
});
const item = (id: string): ArchiveMessage => archive.archiveState.items.find((m) => m.id === id)!;
const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

beforeEach(async () => {
  vi.useRealTimers();
  optimisticRows.clear();
  own.cancelEdit();
  env.notices.length = 0;
  env.page.mockReset().mockResolvedValue([]);
  env.reread.mockReset().mockImplementation(async (ids) => env.rows.filter((m) => ids.includes(m.id)).map((m) => ({ ...m })));
  env.react.mockReset().mockResolvedValue(undefined);
  env.edit.mockReset().mockResolvedValue(undefined);
  env.deleteMessage.mockReset().mockResolvedValue(undefined);
  env.votePoll.mockReset().mockResolvedValue(undefined);
  env.ownReactions.mockReset().mockResolvedValue([]);
  env.directory.mockReset().mockResolvedValue([{ id: DM_GUILD_ID, name: 'Direct messages', icon: null, hideInPrivacy: false, channels: [] }]);
  env.rows = [msg('100'), msg('101', { replyToId: '100' }), msg('102')];
  await archive.openArchive(CHANNEL);
  env.page.mockClear();
  env.reread.mockClear();
  env.directory.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('targeted open-channel refreshes', () => {
  it.each(['edits', 'deletes', 'reactions', 'polls', 'attachments', 'links'] as const)(
    'refreshes only named rows and quoting replies via messagesByIds for %s without calling messagePage',
    async (kind) => {
      env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, content: `updated-${kind}` } : m));
      await emit({
        type: 'archive-changed',
        changes: { [CHANNEL]: [kind] },
        insertOnlyChannelIds: [],
        messageIds: { [CHANNEL]: ['100'] },
        liveChannelIds: [CHANNEL],
      });
      expect(env.page).not.toHaveBeenCalled();
      expect(env.reread).toHaveBeenCalledTimes(1);
      expect(env.reread.mock.calls[0]![0]!.sort()).toEqual(['100', '101']);
      expect(item('100').content).toBe(`updated-${kind}`);
    },
  );
});

describe('optimistic interactions', () => {
  it('toggles reactions immediately, handles rapid toggles in order, reconciles without flicker, and rolls back on error', async () => {
    const first = deferred();
    const second = deferred();
    env.react.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    // Click 1: add 👍 immediately (0ms).
    reactions.react(item('100'), THUMBS_UP, true);
    expect(item('100').reactions).toEqual([{ emoji: THUMBS_UP, count: 1, me: true }]);
    expect(reactions.reactedWith(item('100'), THUMBS_UP)).toBe(true);

    // Click 2 while Click 1 is still in flight: remove 👍 immediately (0ms), queued behind Click 1.
    reactions.react(item('100'), THUMBS_UP, false);
    expect(item('100').reactions).toEqual([]);
    await Promise.resolve();
    expect(env.react).toHaveBeenCalledTimes(1);

    // Click 1 resolves and archive updates with me:true; latest intent (me:false) holds without flicker.
    first.resolve();
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, reactions: [{ emoji: THUMBS_UP, count: 1, me: true }] } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['reactions'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100').reactions).toEqual([]);

    // Click 2 runs next, resolves, and reconciles cleanly when archive reports me:false.
    await vi.waitFor(() => expect(env.react).toHaveBeenCalledTimes(2));
    second.resolve();
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, reactions: [] } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['reactions'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100').reactions).toEqual([]);
    expect(env.page).not.toHaveBeenCalled();

    // Error path: normalized Unicode star adds optimistically, then rolls back and alerts on failure.
    const failing = deferred();
    env.react.mockReturnValueOnce(failing.promise);
    reactions.react(item('100'), STAR, true);
    expect(item('100').reactions).toEqual([{ emoji: { id: null, name: '⭐', animated: false }, count: 1, me: true }]);
    failing.reject(new Error('Missing permissions'));
    await vi.waitFor(() => expect(env.notices).toHaveLength(1));
    expect(item('100').reactions).toEqual([]);
    expect(env.notices[0]!.title).toBe("Couldn't add the reaction");

    // Settled reaction is cleared on reread so a later external REMOVE_ALL or removal on another device is visible.
    const addAgain = deferred();
    env.react.mockReturnValueOnce(addAgain.promise);
    reactions.react(item('100'), THUMBS_UP, true);
    addAgain.resolve();
    await vi.waitFor(() => expect(env.react).toHaveBeenCalledTimes(4));
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, reactions: [{ emoji: THUMBS_UP, count: 1, me: true }] } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['reactions'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100').reactions).toEqual([{ emoji: THUMBS_UP, count: 1, me: true }]);
    // Later mod REMOVE_ALL removes 👍: settled overlay must not mask the archive update.
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, reactions: [] } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['reactions'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100').reactions).toEqual([]);
  });

  it('closes the inline editor and updates text immediately, clears after reread for later external edits, and handles error recovery', async () => {
    const ok = deferred();
    env.edit.mockReturnValueOnce(ok.promise);
    own.startEdit(item('100'));
    own.setEditText('edited live');
    const saving = own.saveEdit();
    expect(own.editingId()).toBeNull();
    expect(item('100').content).toBe('edited live');
    expect(item('100').editedTs).not.toBeNull();

    // A stale reread already in flight before settle must not drop the settled overlay early.
    const staleReread = deferred<ArchiveMessage[]>();
    env.reread.mockReturnValueOnce(staleReread.promise);
    const staleRefresh = emit({ type: 'archive-changed', changes: { [CHANNEL]: ['edits'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    await vi.waitFor(() => expect(env.reread).toHaveBeenCalledTimes(1));
    ok.resolve();
    await saving;
    staleReread.resolve([msg('100', { content: 'msg 100' })]);
    await staleRefresh;
    expect(item('100').content).toBe('edited live');

    // A reread started after settle confirms and drops the overlay; a subsequent edit from phone shows immediately.
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, content: 'edited live', editedTs: 999 } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['edits'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100')).toMatchObject({ content: 'edited live', editedTs: 999 });
    env.rows = env.rows.map((m) => (m.id === '100' ? { ...m, content: 'from phone', editedTs: 1001 } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['edits'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    expect(item('100')).toMatchObject({ content: 'from phone', editedTs: 1001 });

    // Error restores draft and inline error when no newer edit opened and message is still shown.
    const fail1 = deferred();
    env.edit.mockReturnValueOnce(fail1.promise);
    own.startEdit(item('100'));
    own.setEditText('broken edit');
    const failed1 = own.saveEdit();
    expect(own.editingId()).toBeNull();
    expect(item('100').content).toBe('broken edit');
    fail1.reject(new Error('Discord refused edit'));
    await expect(failed1).rejects.toThrow('Discord refused edit');
    expect(item('100').content).toBe('from phone');
    expect(own.editingId()).toBe('100');
    expect(own.editText()).toBe('broken edit');
    expect(own.editError()).toContain('Discord refused edit');

    // Error alerts via notice without clobbering if another edit opened while in flight.
    const fail2 = deferred();
    env.edit.mockReturnValueOnce(fail2.promise);
    own.startEdit(item('100'));
    own.setEditText('another failed edit');
    const failed2 = own.saveEdit();
    own.startEdit(item('102'));
    fail2.reject(new Error('Rate limited'));
    await expect(failed2).rejects.toThrow('Rate limited');
    expect(own.editingId()).toBe('102');
    expect(item('100').content).toBe('from phone');
    expect(env.notices.at(-1)?.title).toBe("Couldn't edit the message");

    // Switching away from the channel before an edit fails alerts via notice instead of restoring an off-screen draft.
    own.cancelEdit();
    const fail3 = deferred();
    env.edit.mockReturnValueOnce(fail3.promise);
    own.startEdit(item('100'));
    own.setEditText('edit before switch');
    const failed3 = own.saveEdit();
    const otherChannel = '200000000000000002';
    env.rows = [{ ...msg('200'), channelId: otherChannel }];
    await archive.openArchive(otherChannel);
    const noticesBefore = env.notices.length;
    fail3.reject(new Error('Channel gone'));
    await expect(failed3).rejects.toThrow('Channel gone');
    expect(own.editingId()).toBeNull();
    expect(env.notices).toHaveLength(noticesBefore + 1);
    expect(env.notices.at(-1)?.title).toBe("Couldn't edit the message");
  });

  it('asks before an edit that empties a message deletes it; declining keeps the editor open', async () => {
    own.startEdit(item('100'));
    own.setEditText(' ');
    await own.saveEdit();
    expect(env.deleteMessage).not.toHaveBeenCalled();
    expect(item('100').deletedAt).toBeNull();
    expect(own.deletingMessage()?.id).toBe('100');
    own.closeDeleteDialog();
    expect(own.editingId()).toBe('100');
    expect(own.editText()).toBe(' ');

    await own.saveEdit();
    await own.confirmDelete(own.deletingMessage()!);
    expect(env.deleteMessage).toHaveBeenCalledTimes(1);
    expect(own.editingId()).toBeNull();
    expect(item('100').deletedAt).not.toBeNull();
  });

  it('saving a message that has no text, such as a poll, unchanged only closes the editor', async () => {
    env.rows = [msg('100', { content: '' })];
    await archive.openArchive(CHANNEL);
    own.startEdit(item('100'));
    await own.saveEdit();
    expect(own.editingId()).toBeNull();
    expect(own.deletingMessage()).toBeNull();
    expect(env.deleteMessage).not.toHaveBeenCalled();
    expect(env.edit).not.toHaveBeenCalled();
  });

  it('marks deleted optimistically on confirm, rolls back on failure, and respects notify: false', async () => {
    const fail = deferred();
    env.deleteMessage.mockReturnValueOnce(fail.promise);
    own.deleteMessage(item('102'));
    expect(own.deletingMessage()?.id).toBe('102');
    const deleting = own.confirmDelete(item('102'));
    expect(own.deletingMessage()).toBeNull();
    expect(item('102').deletedAt).not.toBeNull();
    fail.reject(new Error('Unknown message'));
    await expect(deleting).rejects.toThrow('Unknown message');
    expect(item('102').deletedAt).toBeNull();
    expect(env.notices.at(-1)?.title).toBe("Couldn't delete the message");

    // Attachment-deletion path passes notify: false so the dialog keeps its single inline error.
    const noticesBefore = env.notices.length;
    const failQuiet = deferred();
    env.deleteMessage.mockReturnValueOnce(failQuiet.promise);
    const quiet = own.confirmDelete(item('102'), { notify: false });
    expect(item('102').deletedAt).not.toBeNull();
    failQuiet.reject(new Error('Forbidden'));
    await expect(quiet).rejects.toThrow('Forbidden');
    expect(item('102').deletedAt).toBeNull();
    expect(env.notices).toHaveLength(noticesBefore);
  });

  it('applies poll votes optimistically, clears after reread for later external updates, and rolls back on failure', async () => {
    const pollMsg = msg('103', {
      poll: {
        question: 'Lunch?',
        answers: [
          { id: 1, text: 'Pizza', emoji: null, votes: 2, mine: false },
          { id: 2, text: 'Tacos', emoji: null, votes: 1, mine: false },
        ],
        multiselect: false,
        expiresAt: null,
        finalized: false,
      },
    });
    env.rows = [...env.rows, pollMsg];
    await archive.openArchive(CHANNEL);
    env.page.mockClear();
    env.reread.mockClear();

    const ok = deferred();
    env.votePoll.mockReturnValueOnce(ok.promise);
    const voting = polls.votePoll(item('103'), [1]);
    expect(item('103').poll!.answers.map((a) => [a.id, a.votes, a.mine])).toEqual([[1, 3, true], [2, 1, false]]);
    ok.resolve();
    await voting;
    // No redundant refreshLoaded; live archive-changed reconciles it.
    expect(env.reread).not.toHaveBeenCalled();
    env.rows = env.rows.map((m) => (m.id === '103' ? {
      ...m,
      poll: {
        ...m.poll!,
        answers: m.poll!.answers.map((a) => (a.id === 1 ? { ...a, votes: 3, mine: true } : a)),
      },
    } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['polls'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['103'] } });
    expect(item('103').poll!.answers.map((a) => [a.id, a.votes, a.mine])).toEqual([[1, 3, true], [2, 1, false]]);

    // Removing the vote on another device updates immediately (settled overlay was dropped by the reread above).
    env.rows = env.rows.map((m) => (m.id === '103' ? {
      ...m,
      poll: {
        ...m.poll!,
        answers: m.poll!.answers.map((a) => (a.id === 1 ? { ...a, votes: 2, mine: false } : a)),
      },
    } : m));
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['polls'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['103'] } });
    expect(item('103').poll!.answers.map((a) => [a.id, a.votes, a.mine])).toEqual([[1, 2, false], [2, 1, false]]);

    const fail = deferred();
    env.votePoll.mockReturnValueOnce(fail.promise);
    const failing = polls.votePoll(item('103'), [2]);
    expect(item('103').poll!.answers.map((a) => [a.id, a.votes, a.mine])).toEqual([[1, 2, false], [2, 2, true]]);
    fail.reject(new Error('Poll closed'));
    await expect(failing).rejects.toThrow('Poll closed');
    expect(item('103').poll!.answers.map((a) => [a.id, a.votes, a.mine])).toEqual([[1, 2, false], [2, 1, false]]);
  });
});

describe('directory refetch reduction and coalescing', () => {
  it('ignores edits and coalesces channel-read plus read-states-changed into one directory fetch', async () => {
    vi.useFakeTimers();
    env.directory.mockClear();
    // Edits never refetch the directory.
    await emit({ type: 'archive-changed', changes: { [CHANNEL]: ['edits'] }, insertOnlyChannelIds: [], messageIds: { [CHANNEL]: ['100'] } });
    await vi.advanceTimersByTimeAsync(200);
    expect(env.directory).not.toHaveBeenCalled();

    // Opening/reading a channel emits channel-read then read-states-changed milliseconds later: only 1 fetch.
    await emit({ type: 'channel-read', channelId: CHANNEL, messageId: '102' });
    expect(env.directory).not.toHaveBeenCalled();
    await emit({ type: 'read-states-changed', states: [{ channelId: CHANNEL, ackId: '102', mentionCount: 0 }] });
    expect(env.directory).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(env.directory).toHaveBeenCalledTimes(1);

    // A standalone channel-read with no companion read-states-changed still fetches once after coalescing.
    await emit({ type: 'channel-read', channelId: CHANNEL, messageId: '102' });
    await vi.advanceTimersByTimeAsync(60);
    expect(env.directory).toHaveBeenCalledTimes(2);
  });
});
