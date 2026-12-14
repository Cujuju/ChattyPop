// Optimistic overlays for owner interactions (reactions, edits, deletes, poll votes) until the archive refresh lands.
import { createSignal } from 'solid-js';
import type { ArchiveEmoji, ArchiveMessage } from '@shared/contract';
import { normalizeUnicodeReaction } from '@shared/discord';
import type { ArchivePoll } from '@shared/polls';

/** Canonical key matching custom emoji by id and Unicode emoji by normalized sequence. */
export const reactionKey = (emoji: ArchiveEmoji): string => (emoji.id ? emoji.id : normalizeUnicodeReaction(emoji.name));

interface OptimisticReaction {
  channelId: string;
  emoji: ArchiveEmoji;
  desiredMe: boolean;
  op: number;
  settled: boolean;
  settledRow: ArchiveMessage | null;
}

interface OptimisticEdit {
  channelId: string;
  content: string;
  editedTs: number;
  op: number;
  settled: boolean;
  settledRow: ArchiveMessage | null;
}

interface OptimisticDelete {
  channelId: string;
  deletedAt: number;
  op: number;
  settled: boolean;
  settledRow: ArchiveMessage | null;
}

interface OptimisticPoll {
  channelId: string;
  answerIds: ReadonlySet<number>;
  op: number;
  settled: boolean;
  settledRow: ArchiveMessage | null;
}

const archivedHasReactionMe = (row: ArchiveMessage, key: string): boolean =>
  row.reactions.some((r) => r.me && reactionKey(r.emoji) === key);

const pollMatchesVote = (poll: ArchivePoll, answerIds: ReadonlySet<number>): boolean =>
  poll.answers.every((a) => a.mine === answerIds.has(a.id));

function applyReactions(base: ArchiveMessage['reactions'], pending: ReadonlyMap<string, OptimisticReaction>): ArchiveMessage['reactions'] {
  let next: ArchiveMessage['reactions'] | null = null;
  for (const [key, entry] of pending) {
    const list = next ?? base;
    const index = list.findIndex((r) => reactionKey(r.emoji) === key);
    const hit = index >= 0 ? list[index]! : null;
    const baseMe = hit?.me === true;
    if (baseMe === entry.desiredMe) continue;
    next ??= base.slice();
    if (entry.desiredMe) {
      if (hit) next[index] = { ...hit, count: hit.count + 1, me: true };
      else {
        const emoji: ArchiveEmoji = entry.emoji.id
          ? { id: entry.emoji.id, name: entry.emoji.name, animated: entry.emoji.animated }
          : { id: null, name: normalizeUnicodeReaction(entry.emoji.name), animated: false };
        next.push({ emoji, count: 1, me: true });
      }
    } else if (hit) {
      if (hit.count > 1) next[index] = { ...hit, count: hit.count - 1, me: false };
      else next.splice(index, 1);
    }
  }
  return next ?? base;
}

function applyPoll(base: ArchivePoll, answerIds: ReadonlySet<number>): ArchivePoll {
  let changed = false;
  const answers = base.answers.map((a) => {
    const want = answerIds.has(a.id);
    if (a.mine === want) return a;
    changed = true;
    return { ...a, mine: want, votes: Math.max(0, a.votes + (want ? 1 : -1)) };
  });
  return changed ? { ...base, answers } : base;
}

export function createOptimisticRows() {
  const [version, setVersion] = createSignal(0);
  const bump = (): void => void setVersion((n) => n + 1);
  let nextOp = 0;
  let lastArchived = new Map<string, ArchiveMessage>();
  let loadedChannelId: string | null = null;

  const reactions = new Map<string, Map<string, OptimisticReaction>>();
  const edits = new Map<string, OptimisticEdit>();
  const deletes = new Map<string, OptimisticDelete>();
  const polls = new Map<string, OptimisticPoll>();

  const hasAny = (): boolean => reactions.size > 0 || edits.size > 0 || deletes.size > 0 || polls.size > 0;

  function beginReaction(channelId: string, messageId: string, emoji: ArchiveEmoji, desiredMe: boolean): number {
    const op = ++nextOp;
    const key = reactionKey(emoji);
    let perMessage = reactions.get(messageId);
    if (!perMessage) {
      perMessage = new Map();
      reactions.set(messageId, perMessage);
    }
    perMessage.set(key, { channelId, emoji, desiredMe, op, settled: false, settledRow: null });
    bump();
    return op;
  }

  function settleReaction(messageId: string, emoji: ArchiveEmoji, op: number): void {
    const key = reactionKey(emoji);
    const perMessage = reactions.get(messageId);
    const entry = perMessage?.get(key);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if ((row && archivedHasReactionMe(row, key) === entry.desiredMe) || (!row && loadedChannelId !== null && loadedChannelId !== entry.channelId)) {
      perMessage!.delete(key);
      if (!perMessage!.size) reactions.delete(messageId);
      bump();
      return;
    }
    entry.settled = true;
    entry.settledRow = row;
  }

  function rollbackReaction(messageId: string, emoji: ArchiveEmoji, op: number): boolean {
    const key = reactionKey(emoji);
    const perMessage = reactions.get(messageId);
    const entry = perMessage?.get(key);
    if (!entry || entry.op !== op) return false;
    perMessage!.delete(key);
    if (!perMessage!.size) reactions.delete(messageId);
    bump();
    return true;
  }

  function beginEdit(channelId: string, messageId: string, content: string, editedTs: number): number {
    const op = ++nextOp;
    edits.set(messageId, { channelId, content, editedTs, op, settled: false, settledRow: null });
    bump();
    return op;
  }

  function settleEdit(messageId: string, op: number): void {
    const entry = edits.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if ((row && row.content === entry.content) || (!row && loadedChannelId !== null && loadedChannelId !== entry.channelId)) {
      edits.delete(messageId);
      bump();
      return;
    }
    entry.settled = true;
    entry.settledRow = row;
  }

  function rollbackEdit(messageId: string, op: number): boolean {
    const entry = edits.get(messageId);
    if (!entry || entry.op !== op) return false;
    edits.delete(messageId);
    bump();
    return true;
  }

  function beginDelete(channelId: string, messageId: string, deletedAt: number): number {
    const op = ++nextOp;
    deletes.set(messageId, { channelId, deletedAt, op, settled: false, settledRow: null });
    bump();
    return op;
  }

  function settleDelete(messageId: string, op: number): void {
    const entry = deletes.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if ((row && row.deletedAt !== null) || (!row && loadedChannelId !== null && loadedChannelId !== entry.channelId)) {
      deletes.delete(messageId);
      bump();
      return;
    }
    entry.settled = true;
    entry.settledRow = row;
  }

  function rollbackDelete(messageId: string, op: number): boolean {
    const entry = deletes.get(messageId);
    if (!entry || entry.op !== op) return false;
    deletes.delete(messageId);
    bump();
    return true;
  }

  function beginPollVote(channelId: string, messageId: string, answerIds: readonly number[]): number {
    const op = ++nextOp;
    polls.set(messageId, { channelId, answerIds: new Set(answerIds), op, settled: false, settledRow: null });
    bump();
    return op;
  }

  function settlePollVote(messageId: string, op: number): void {
    const entry = polls.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if ((row && (!row.poll || pollMatchesVote(row.poll, entry.answerIds))) || (!row && loadedChannelId !== null && loadedChannelId !== entry.channelId)) {
      polls.delete(messageId);
      bump();
      return;
    }
    entry.settled = true;
    entry.settledRow = row;
  }

  function rollbackPollVote(messageId: string, op: number): boolean {
    const entry = polls.get(messageId);
    if (!entry || entry.op !== op) return false;
    polls.delete(messageId);
    bump();
    return true;
  }

  function shouldDropSettled(
    entry: { channelId: string; settled: boolean; settledRow: ArchiveMessage | null },
    row: ArchiveMessage | undefined,
    matches: (r: ArchiveMessage) => boolean,
  ): boolean {
    if (!entry.settled) return false;
    if (!row) return entry.settledRow !== null || (loadedChannelId !== null && loadedChannelId !== entry.channelId);
    return row !== entry.settledRow || matches(row);
  }

  /** Drops settled overlays once a newer archived snapshot replaces the row or the window moves away. */
  function reconcile(rows: readonly ArchiveMessage[]): void {
    const byId = new Map<string, ArchiveMessage>();
    for (const row of rows) byId.set(row.id, row);
    lastArchived = byId;
    loadedChannelId = rows[0]?.channelId ?? null;
    if (!hasAny()) return;

    let changed = false;
    for (const [messageId, perMessage] of reactions) {
      const row = byId.get(messageId);
      for (const [key, entry] of perMessage) {
        if (shouldDropSettled(entry, row, (r) => archivedHasReactionMe(r, key) === entry.desiredMe)) {
          perMessage.delete(key);
          changed = true;
        }
      }
      if (!perMessage.size) reactions.delete(messageId);
    }
    for (const [messageId, entry] of edits) {
      if (shouldDropSettled(entry, byId.get(messageId), (r) => r.content === entry.content)) {
        edits.delete(messageId);
        changed = true;
      }
    }
    for (const [messageId, entry] of deletes) {
      if (shouldDropSettled(entry, byId.get(messageId), (r) => r.deletedAt !== null)) {
        deletes.delete(messageId);
        changed = true;
      }
    }
    for (const [messageId, entry] of polls) {
      if (shouldDropSettled(entry, byId.get(messageId), (r) => !r.poll || pollMatchesVote(r.poll, entry.answerIds))) {
        polls.delete(messageId);
        changed = true;
      }
    }
    if (changed) bump();
  }

  function apply(rows: readonly ArchiveMessage[]): ArchiveMessage[] {
    version();
    if (!hasAny()) return rows as ArchiveMessage[];
    let copied: ArchiveMessage[] | null = null;
    for (let i = 0; i < rows.length; i++) {
      const m = rows[i]!;
      const pendingReactions = reactions.get(m.id);
      const pendingEdit = edits.get(m.id);
      const pendingDelete = deletes.get(m.id);
      const pendingPoll = polls.get(m.id);
      if (!pendingReactions && !pendingEdit && !pendingDelete && !pendingPoll) continue;

      const nextReactions = pendingReactions ? applyReactions(m.reactions, pendingReactions) : m.reactions;
      const nextContent = pendingEdit ? pendingEdit.content : m.content;
      const nextEditedTs = pendingEdit ? (m.editedTs ?? pendingEdit.editedTs) : m.editedTs;
      const nextDeletedAt = pendingDelete ? (m.deletedAt ?? pendingDelete.deletedAt) : m.deletedAt;
      const nextPoll = pendingPoll && m.poll ? applyPoll(m.poll, pendingPoll.answerIds) : m.poll;

      if (
        nextReactions === m.reactions
        && nextContent === m.content
        && nextEditedTs === m.editedTs
        && nextDeletedAt === m.deletedAt
        && nextPoll === m.poll
      ) continue;

      copied ??= rows.slice();
      copied[i] = {
        ...m,
        reactions: nextReactions,
        content: nextContent,
        editedTs: nextEditedTs,
        deletedAt: nextDeletedAt,
        poll: nextPoll,
      };
    }
    return copied ?? (rows as ArchiveMessage[]);
  }

  function clear(): void {
    const had = hasAny();
    reactions.clear();
    edits.clear();
    deletes.clear();
    polls.clear();
    lastArchived = new Map();
    loadedChannelId = null;
    if (had) bump();
  }

  return {
    beginReaction,
    settleReaction,
    rollbackReaction,
    beginEdit,
    settleEdit,
    rollbackEdit,
    beginDelete,
    settleDelete,
    rollbackDelete,
    beginPollVote,
    settlePollVote,
    rollbackPollVote,
    reconcile,
    apply,
    clear,
  };
}

export const optimisticRows = createOptimisticRows();
