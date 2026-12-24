import { batchWrites } from '@plugin-sdk/renderer/containment';
// The Archive composer: sends a channel's draft (drafts.ts) as the owner, through the outbox.
import { createSignal } from 'solid-js';
import { unwrap } from 'solid-js/store';
import { applyBuiltinCommand, expandEmojiTokens, expandMentionTokens, pickedMentionNames, type Gif, type OwnerMessage } from '@shared/compose';
import { newNonce } from '@shared/discord';
import type { PollDraft } from '@shared/polls';
import { convertEmoticons } from '@shared/emoticons';
import { discordChatSettings } from './chatSettings';
import { clearTypingThrottle, takeDraft, type SavedDraft } from './drafts';
import { enqueue } from './outbox';
import { selfId } from './ownMessages';
import { cancelReply, replyPing, replyTarget } from './reply';

/** Bumped to move the typing into the shown composer (a conversation just opened there). */
const [composerFocus, setComposerFocus] = createSignal(0);
export { composerFocus };
export const focusComposer = (): void => void setComposerFocus((n) => n + 1);

export { attachFiles, attachLongPaste, customEmojiToken, draftError, draftFiles, draftText, mentionCandidateToken, removeFile, setFileOptions, setDraftText, type DraftFile, type DraftFileInput } from './drafts';

/** The reply the composer carries: the target, while it is in this channel. */
const replyIn = (channelId: string): OwnerMessage['replyTo'] => {
  const t = replyTarget();
  return t && t.channelId === channelId ? { messageId: t.id, ping: replyPing() } : null;
};

/** Discord's "Automatically convert emoticons": applied to what is sent, not to the draft kept for editing. */
const convertedText = (draft: SavedDraft): string => (discordChatSettings().convertEmoticons ? convertEmoticons(draft.text) : draft.text);

/**
 * What a draft sends: emoticons converted, emoji and mention tokens expanded, then built-in commands applied: the `_` /me
 * adds would read as part of a name beside it.
 */
export const outgoingText = (draft: SavedDraft): string =>
  applyBuiltinCommand(expandMentionTokens(expandEmojiTokens(convertedText(draft), new Map(draft.emoji)), new Map(draft.mentions)));

/** Clears drafts/replies immediately while queuing text/stickers with built-in rewrites. Editing unsent entries restores them into empty drafts. */
export function sendDraft(channelId: string, stickerId: string | null = null): void {
  batchWrites(() => {
    const replyTo = replyIn(channelId);
    // Unwrapped: the saved draft is kept in IndexedDB, which can't clone a store proxy.
    const target = replyTo ? unwrap(replyTarget()) : null;
    const draft = takeDraft(channelId, target, true);
    if (target) cancelReply();
    const { files } = draft;
    enqueue({
      channelId,
      label: convertedText(draft).trim() || (stickerId ? 'Sticker' : `${files.length} ${files.length === 1 ? 'file' : 'files'}`),
      message: {
        channelId,
        text: outgoingText(draft),
        replyTo,
        files: [],
        stickerId,
        gif: null,
        nonce: newNonce(),
        accountId: selfId(),
      },
      files,
      mentions: pickedMentionNames(draft.mentions ?? []),
      // A sticker isn't part of the draft, so a message with one can't go back.
      draft: stickerId === null ? draft : null,
    });
  });
}

/** Queues a GIF on its own, as the live client sends it (its page URL as the text); the typed draft stays. */
export function sendGif(channelId: string, gif: Gif, query: string): void {
  clearTypingThrottle(channelId);
  const replyTo = replyIn(channelId);
  if (replyTo) cancelReply();
  enqueue({
    channelId,
    label: 'GIF',
    message: { channelId, text: gif.url, replyTo, files: [], stickerId: null, gif: { id: gif.id, query }, nonce: newNonce(), accountId: selfId() },
    files: [],
    mentions: {},
    draft: null,
  });
}

/** Queues a poll on its own, as Discord's poll creator posts it; the typed draft stays. main checks it as Discord would. */
export function sendPoll(channelId: string, poll: PollDraft): void {
  clearTypingThrottle(channelId);
  const replyTo = replyIn(channelId);
  if (replyTo) cancelReply();
  enqueue({
    channelId,
    label: `Poll: ${poll.question.trim()}`,
    message: { channelId, text: '', replyTo, files: [], stickerId: null, gif: null, poll, nonce: newNonce(), accountId: selfId() },
    files: [],
    mentions: {},
    draft: null,
  });
}
