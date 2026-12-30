// Plugin SDK, posting tier (docs/plugin-architecture.md §4): public state and host UI behind the message box, hover
// actions and menu items, for plugins adding to them. Writes still meet main's posting lock.

// The draft, its send paths and the outbox.
export {
  attachFiles,
  attachLongPaste,
  composerFocus,
  customEmojiToken,
  draftError,
  draftFiles,
  draftText,
  mentionCandidateToken,
  removeFile,
  setFileOptions,
  sendDraft,
  sendGif,
  sendPoll,
  setDraftText,
  type DraftFile,
  type DraftFileInput,
} from '@/state/composer';
/** Drafts set aside per channel (SDK 3.4): stash the box's draft, list the stash, bring one back. */
export { dropStashedDraft, stashDraft, stashedDrafts, unstashDraft } from '@/state/draftStash';
export type { SavedDraft } from '@/state/drafts';
export { discardSend, dismissSending, editSend, outgoing, retrySend, sendingDismissed, type Outgoing } from '@/state/outbox';

// Slash commands: the menu, the command being filled in, and its options.
export { commandsError, commandsLoading, menuSections, openCommandMenu, searchEntities, type MenuItem as CommandMenuItem, type MenuSection as CommandMenuSection } from '@/state/commands';
export {
  addOption,
  cancelCommand,
  commandDraft,
  commandReady,
  missingOptions,
  pickOption,
  removeOption,
  runCommand,
  setCommandTail,
  setOptionFile,
  setOptionText,
  startCommand,
  startThread,
  suggest,
  unfinishedOptions,
} from '@/state/commandDraft';
export { canStartThread, createThread } from '@/state/localCommands';
export type { NewThread } from '@shared/commands';
export { entityKind, entityQuery, listedChoices, optionalLeft, picksFromList, type FilledOption } from '@/state/commandOptions';
export { OPTION, type CommandOption } from '@shared/commands';

// A message's own actions: edit, reply, forward, delete; each `can*` says whether it applies.
export { canDelete, canEdit, createOwnAuthor, deleteMessage, editingId, lastEditable, startEdit } from '@/state/ownMessages';
export { canChangeAttachment, deleteAttachment, modifyAttachment } from '@/state/ownAttachments';
export { canReply, cancelReply, replyPing, replyTarget, setReplyPing, startReply } from '@/state/reply';
export { canForward, startForward } from '@/state/forward';
export { isPrivateThread } from '@/state/directory';

// Expressions and mentions the box suggests and picks.
export {
  EMOJI_SUGGEST_MIN_CHARS,
  emojiSuggestions,
  expressionCatalog,
  loadExpressions,
  loadUnicodeEmojiData,
  loaded,
  searchGifs,
  type EmojiSuggestion,
} from '@/state/expressions';
export { cancelMemberRequest, membersVersion, mentionSuggestions, requestMembers } from '@/state/mentions';
export { SUPPRESS_NOTIFICATIONS, canUseSticker, typedBuiltin, type Gif, type GuildSticker, type Sticker } from '@shared/compose';
export type { MentionCandidate } from '@shared/contract';
export { appIconUrl, gifPreviewUrl } from '@shared/media';
export { anyNameMatches } from '@shared/nameMatch';

// Host UI the box reuses: the emoji tabs and picker parts the reaction picker shares, icons, keys and list navigation.
export { ServerEmojiTab, SystemEmojiTab, type EmojiPick } from '@/panels/chat/compose/EmojiTab';
export { EmojiPicker } from '@/panels/chat/compose/EmojiPicker';
export { asReaction } from '@/state/reactions';
export { PickerSearch, PickerSection, guildOrder, normalQuery } from '@/panels/chat/compose/PickerParts';
export { hexColor } from '@/panels/chat/MessageExtras';
export { StickerArt } from '@/ui/StickerArt';
export { SolidIcon, type SolidIconName } from '@/ui/solidIcons';
export { enterSends, enterToSend } from '@/ui/enterToSend';
export { DraftField, type DraftFieldHandle } from '@/ui/DraftField';
export { createListNav, type ListNav } from '@/ui/listNav';
// Menus typed into a text field (SDK 4.17): the token at the caret, keyboard picking, and `:name` emoji with its list.
export { activeAfter, createEmojiSuggest, createTextMenu, createTypedToken, type RefreshedAnswer, type TextMenu, type TypedToken } from '@/ui/typedMenus';
export { EmojiSuggest } from '@/ui/EmojiSuggestions';

// Discord's server-side scheduled messages (desktop composer and channel list).
export {
  clearScheduleUnconfirmed, loadScheduledAvailability, refreshScheduledMessages, removeScheduledMessage, scheduleDraft, schedulePoll,
  scheduledForChannel, scheduledLimit, scheduledListError, scheduledLoading, scheduledNotice, scheduledTime, schedulingAvailable,
  schedulingBusy, schedulingUnconfirmed, setScheduledTime, updateScheduledMessage,
} from '@/state/scheduledMessages';
export {
  defaultScheduleTime, schedulePresets, scheduleTimeLabel, scheduleWindowError, scheduledStateLabel,
  type ScheduledMessage, type ScheduledUpdate,
} from '@shared/scheduledMessages';
