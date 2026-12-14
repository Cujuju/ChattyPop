// Optimistic overlays for owner interactions (reactions, edits, deletes, poll votes) until a subsequent archive read confirms them.
import { createSignal } from 'solid-js';
import type { ArchiveEmoji, ArchiveMessage } from '@shared/contract';
import { normalizeUnicodeReaction } from '@shared/discord';
import type { ArchivePoll } from '@shared/polls';

/** Canonical key matching custom emoji by id and Unicode emoji by normalized sequence. */
export const reactionKey = (emoji: ArchiveEmoji): string => (emoji.id ? emoji.id : normalizeUnicodeReaction(emoji.name));

interface SettledState {
  channelId: string;
  op: number;
  /** Read sequence active when the interaction began; early settle drops only if a newer read has confirmed the row. */
  startedAt: number;
  /** Read sequence active when the RPC resolved; a read started strictly after this supersedes the overlay. */
  settledAt: number | null;
}

interface OptimisticReaction extends SettledState {
  emoji: ArchiveEmoji;
  desiredMe: boolean;
}

interface OptimisticEdit extends SettledState {
  content: string;
  editedTs: number;
}

interface OptimisticDelete extends SettledState {
  deletedAt: number;
}

interface OptimisticPoll extends SettledState {
  answerIds: ReadonlySet<number>;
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
  let readSeq = 0;
  let lastArchived = new Map<string, ArchiveMessage>();
  const lastConfirmed = new Map<string, number>();

  const reactions = new Map<string, Map<string, OptimisticReaction>>();
  const edits = new Map<string, OptimisticEdit>();
  const deletes = new Map<string, OptimisticDelete>();
  const polls = new Map<string, OptimisticPoll>();

  const hasAny = (): boolean => reactions.size > 0 || edits.size > 0 || deletes.size > 0 || polls.size > 0;
  const refreshedSinceStart = (messageId: string, startedAt: number): boolean => (lastConfirmed.get(messageId) ?? 0) > startedAt;

  /** Allocates a monotonic sequence number before starting an archive read. */
  const startRead = (): number => ++readSeq;

  function beginReaction(channelId: string, messageId: string, emoji: ArchiveEmoji, desiredMe: boolean): number {
    const op = ++nextOp;
    const key = reactionKey(emoji);
    let perMessage = reactions.get(messageId);
    if (!perMessage) {
      perMessage = new Map();
      reactions.set(messageId, perMessage);
    }
    perMessage.set(key, { channelId, emoji, desiredMe, op, startedAt: readSeq, settledAt: null });
    bump();
    return op;
  }

  function settleReaction(messageId: string, emoji: ArchiveEmoji, op: number): void {
    const key = reactionKey(emoji);
    const perMessage = reactions.get(messageId);
    const entry = perMessage?.get(key);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if (row && refreshedSinceStart(messageId, entry.startedAt) && archivedHasReactionMe(row, key) === entry.desiredMe) {
      perMessage!.delete(key);
      if (!perMessage!.size) reactions.delete(messageId);
      bump();
      return;
    }
    entry.settledAt = readSeq;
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
    edits.set(messageId, { channelId, content, editedTs, op, startedAt: readSeq, settledAt: null });
    bump();
    return op;
  }

  function settleEdit(messageId: string, op: number): void {
    const entry = edits.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if (row && refreshedSinceStart(messageId, entry.startedAt) && (row.content === entry.content || row.content === entry.content.trim())) {
      edits.delete(messageId);
      bump();
      return;
    }
    entry.settledAt = readSeq;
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
    deletes.set(messageId, { channelId, deletedAt, op, startedAt: readSeq, settledAt: null });
    bump();
    return op;
  }

  function settleDelete(messageId: string, op: number): void {
    const entry = deletes.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if (row && refreshedSinceStart(messageId, entry.startedAt) && row.deletedAt !== null) {
      deletes.delete(messageId);
      bump();
      return;
    }
    entry.settledAt = readSeq;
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
    polls.set(messageId, { channelId, answerIds: new Set(answerIds), op, startedAt: readSeq, settledAt: null });
    bump();
    return op;
  }

  function settlePollVote(messageId: string, op: number): void {
    const entry = polls.get(messageId);
    if (!entry || entry.op !== op) return;
    const row = lastArchived.get(messageId) ?? null;
    if (row && refreshedSinceStart(messageId, entry.startedAt) && (!row.poll || pollMatchesVote(row.poll, entry.answerIds))) {
      polls.delete(messageId);
      bump();
      return;
    }
    entry.settledAt = readSeq;
  }

  function rollbackPollVote(messageId: string, op: number): boolean {
    const entry = polls.get(messageId);
    if (!entry || entry.op !== op) return false;
    polls.delete(messageId);
    bump();
    return true;
  }

  const confirmedBy = (entry: SettledState, seq: number): boolean => entry.settledAt !== null && seq > entry.settledAt;

  /** Drops settled overlays for `ids` when a read started strictly after settle has applied. */
  function confirmRows(ids: readonly string[], seq: number): void {
    if (!ids.length) return;
    for (const id of ids) {
      if ((lastConfirmed.get(id) ?? 0) < seq) lastConfirmed.set(id, seq);
    }
    if (!hasAny()) return;
    let changed = false;
    for (const id of ids) {
      const perMessage = reactions.get(id);
      if (perMessage) {
        for (const [key, entry] of perMessage) {
          if (confirmedBy(entry, seq)) {
            perMessage.delete(key);
            changed = true;
          }
        }
        if (!perMessage.size) reactions.delete(id);
      }
      const edit = edits.get(id);
      if (edit && confirmedBy(edit, seq)) {
        edits.delete(id);
        changed = true;
      }
      const del = deletes.get(id);
      if (del && confirmedBy(del, seq)) {
        deletes.delete(id);
        changed = true;
      }
      const poll = polls.get(id);
      if (poll && confirmedBy(poll, seq)) {
        polls.delete(id);
        changed = true;
      }
    }
    if (changed) bump();
  }

  /** Drops settled overlays confirmed by a window reload or left behind on another channel. */
  function confirmChannel(channelId: string | null, loadedIds: readonly string[], seq: number): void {
    lastConfirmed.clear();
    for (const id of loadedIds) lastConfirmed.set(id, seq);
    if (!hasAny()) return;
    const loaded = new Set(loadedIds);
    const drop = (messageId: string, entry: SettledState): boolean =>
      entry.settledAt !== null && (channelId === null || entry.channelId !== channelId || !loaded.has(messageId) || seq > entry.settledAt);
    let changed = false;
    for (const [messageId, perMessage] of reactions) {
      for (const [key, entry] of perMessage) {
        if (drop(messageId, entry)) {
          perMessage.delete(key);
          changed = true;
        }
      }
      if (!perMessage.size) reactions.delete(messageId);
    }
    for (const [messageId, entry] of edits) {
      if (drop(messageId, entry)) {
        edits.delete(messageId);
        changed = true;
      }
    }
    for (const [messageId, entry] of deletes) {
      if (drop(messageId, entry)) {
        deletes.delete(messageId);
        changed = true;
      }
    }
    for (const [messageId, entry] of polls) {
      if (drop(messageId, entry)) {
        polls.delete(messageId);
        changed = true;
      }
    }
    if (changed) bump();
  }

  /** Keeps a lookup of currently loaded archived proxies so gateway-beats-RPC settles drop immediately. */
  function syncArchived(rows: readonly ArchiveMessage[]): void {
    const byId = new Map<string, ArchiveMessage>();
    for (const row of rows) byId.set(row.id, row);
    lastArchived = byId;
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
    lastConfirmed.clear();
    if (had) bump();
  }

  return {
    startRead,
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
    confirmRows,
    confirmChannel,
    syncArchived,
    apply,
    clear,
  };
}

export const optimisticRows = createOptimisticRows();
