// Per-channel text/files/entity selections persist in IndexedDB on changes and survive reloads/quits. composer.ts sends drafts.
import { createStore } from '@plugin-sdk/renderer/containment';
import { UPLOAD_BYTES_CEILING, emojiToken, mentionToken, type FileOptions, type MentionPick } from '@shared/compose';
import type { ArchiveMessage, MentionCandidate } from '@shared/contract';
import { DISCORD_FILES_PER_MESSAGE_MAX, DISCORD_TEXT_MAX } from '@shared/discord';
import type { CustomEmoji } from '@shared/emoji';
import { mediaKind } from '@shared/media';
import { TYPING_IPC_COALESCE_MS } from '@shared/typing';
import { BYTES_PER_MB } from '@shared/units';
import { api } from '@/api';
import { idbEntries, idbSet, onFlush } from '@/ui/idbStore';
import { savedDraftFile, type DraftFileInput, type SavedDraftFile } from './draftFiles';
import { abandonDraftUpload, copyDraftUpload, startDraftUploads } from './draftUploads';
import { restoreReply } from './reply';
export type { DraftFileInput, SavedDraftFile } from './draftFiles';

/** A file attached to a draft; `previewUrl` is a blob: URL for images and videos, else null. */
export interface DraftFile extends SavedDraftFile {
  id: number;
  previewUrl: string | null;
}

interface Draft {
  text: string;
  files: DraftFile[];
  /** Why files offered weren't all attached. */
  error: string | null;
}

/** A draft taken out to send: plain data (Files by reference), so IndexedDB and the outbox can keep it for Edit. */
export interface SavedDraft {
  text: string;
  files: SavedDraftFile[];
  /** Picked custom emoji by the token shown in the text. */
  emoji: [string, CustomEmoji][];
  /** Picked people and roles by the `@token` shown in the text; absent from drafts saved before mentions. */
  mentions?: [string, MentionPick][];
  /** The message it answered. */
  reply: ArchiveMessage | null;
}

type SavedText = Pick<SavedDraft, 'text' | 'emoji' | 'mentions'>;
/** Text and files are kept apart, so typing doesn't rewrite the files. */
const TEXT_KEY = 'draft-text:';
const FILES_KEY = 'draft-files:';

const [drafts, setDrafts] = createStore<Record<string, Draft>>({});
/** Custom emoji, people and roles picked into each channel's draft, by the token shown in its text; read only when sending. */
const picked = new Map<string, Map<string, CustomEmoji>>();
const mentioned = new Map<string, Map<string, MentionPick>>();
let nextFileId = 0;

function tokensIn<T>(byChannel: Map<string, Map<string, T>>, channelId: string): Map<string, T> {
  let m = byChannel.get(channelId);
  if (!m) byChannel.set(channelId, (m = new Map()));
  return m;
}
const pickedIn = (channelId: string): Map<string, CustomEmoji> => tokensIn(picked, channelId);
const mentionedIn = (channelId: string): Map<string, MentionPick> => tokensIn(mentioned, channelId);
const ensure = (channelId: string): void => {
  if (!drafts[channelId]) setDrafts(channelId, { text: '', files: [], error: null });
};
const previewable = (f: File): boolean => f.type.startsWith('image/') || f.type.startsWith('video/');
const toDraftFile = (input: DraftFileInput): DraftFile => {
  const entry = savedDraftFile(input);
  const draft = { ...entry, id: nextFileId++, previewUrl: previewable(entry.file) ? URL.createObjectURL(entry.file) : null };
  copyDraftUpload(entry, draft);
  return draft;
};
const revoke = (f: DraftFile): void => {
  if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
};

export const draftText = (channelId: string): string => drafts[channelId]?.text ?? '';
export const draftFiles = (channelId: string): DraftFile[] => drafts[channelId]?.files ?? [];
export const isDraftEmpty = (channelId: string): boolean => !draftText(channelId) && !draftFiles(channelId).length;
/** Why the last files offered weren't all attached (over the size or count limit). */
export const draftError = (channelId: string): string | null => drafts[channelId]?.error ?? null;

/** Copies, since a picker's emoji may be a store proxy, which IndexedDB can't clone. */
const emojiEntries = (channelId: string): [string, CustomEmoji][] => [...pickedIn(channelId)].map(([token, e]) => [token, { id: e.id, name: e.name, animated: e.animated }]);
/** Read selected IDs for the editing surface; callers cannot mutate the draft's token map. */
export const customEmojiEntries = emojiEntries;
const mentionEntries = (channelId: string): [string, MentionPick][] => [...mentionedIn(channelId)];
/** Coalesces rapid typing into one IDB write per pause; flushed on send, restore, unload and whenWritten() (residual: <=250 ms on sudden renderer crash). */
export const DRAFT_SAVE_DEBOUNCE_MS = 250;
/** Channels whose text or files were saved this session: what loadSaved read is older than them, even an emptied draft. */
const textSaved = new Set<string>();
const filesSaved = new Set<string>();
const textSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Per-channel timestamp of the last typing IPC sent from this renderer. */
const typingSentAt = new Map<string, number>();

const saveTextNow = (channelId: string): void => {
  const timer = textSaveTimers.get(channelId);
  if (timer !== undefined) {
    clearTimeout(timer);
    textSaveTimers.delete(channelId);
  }
  textSaved.add(channelId);
  idbSet(TEXT_KEY + channelId, draftText(channelId) ? ({ text: draftText(channelId), emoji: emojiEntries(channelId), mentions: mentionEntries(channelId) } satisfies SavedText) : undefined);
};
const scheduleSaveText = (channelId: string): void => {
  // Mark immediately so an in-flight startup scan cannot clobber freshly typed text before the debounce fires.
  textSaved.add(channelId);
  const prev = textSaveTimers.get(channelId);
  if (prev !== undefined) clearTimeout(prev);
  textSaveTimers.set(
    channelId,
    setTimeout(() => {
      textSaveTimers.delete(channelId);
      saveTextNow(channelId);
    }, DRAFT_SAVE_DEBOUNCE_MS),
  );
};
/** Flushes every pending debounced draft text write immediately (page hide / unload). */
export function flushDraftSaves(): void {
  for (const channelId of [...textSaveTimers.keys()]) saveTextNow(channelId);
}
onFlush(flushDraftSaves);
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushDraftSaves);
  window.addEventListener('beforeunload', flushDraftSaves);
}
/** Resets the typing coalesce window after an own message is sent in `channelId`. */
export function clearTypingThrottle(channelId: string): void {
  typingSentAt.delete(channelId);
}
function notifyTyping(channelId: string): void {
  const now = Date.now();
  const last = typingSentAt.get(channelId);
  if (last !== undefined && now - last < TYPING_IPC_COALESCE_MS) return;
  typingSentAt.set(channelId, now);
  void api.discord.typing(channelId).catch(() => undefined);
}
const saveFiles = (channelId: string): void => {
  filesSaved.add(channelId);
  const files = draftFiles(channelId).map(savedDraftFile);
  idbSet(FILES_KEY + channelId, files.length ? files : undefined);
};

export function setDraftText(channelId: string, text: string): void {
  ensure(channelId);
  setDrafts(channelId, 'text', text);
  scheduleSaveText(channelId);
  // Others see the owner typing; throttle IPC to match main's renewal window. Locked posting refuses it.
  if (text) notifyTyping(channelId);
}

/** The `:token:` to insert for a picked custom emoji; sending turns it into Discord's markup. */
export const customEmojiToken = (channelId: string, e: CustomEmoji): string => emojiToken(e, pickedIn(channelId));
/**
 * The `@token` to insert for a picked `@` suggestion: a person's username or a role's name, which sending turns into
 * Discord's mention; @everyone and @here go as typed.
 */
export function mentionCandidateToken(channelId: string, c: MentionCandidate): string {
  if (c.kind === 'everyone' || c.kind === 'here') return `@${c.kind}`;
  if (c.kind === 'role') return mentionToken(c.name, { id: c.id, kind: c.kind }, mentionedIn(channelId));
  return mentionToken(c.username ?? c.name, { id: c.id, kind: c.kind, name: c.name }, mentionedIn(channelId));
}

/** Files a draft may take: within the channel's upload limit, or a video, which sending shrinks to this device's quality. */
const uploadable = (f: File, limit: number): boolean => f.size <= limit || mediaKind({ contentType: f.type, filename: f.name }) === 'video';

/** Each channel's upload limit as last heard from the desktop, refreshed on every attach. */
const limits = new Map<string, number>();
const refreshLimit = (channelId: string): void =>
  void api.discord.uploadLimit(channelId).then(
    (limit) => limits.set(channelId, limit),
    () => undefined,
  );

/**
 * Attaches files (picked, pasted or dropped) to the draft at once, as many as Discord's limits allow; see draftError.
 * Synchronous so a send right after keeps them with its text. Until the channel's limit is known it assumes the ceiling;
 * the desktop still refuses an oversized file when the message is sent.
 */
export function attachFiles(channelId: string, files: DraftFileInput[]): void {
  ensure(channelId);
  refreshLimit(channelId);
  const limit = limits.get(channelId) ?? UPLOAD_BYTES_CEILING;
  const room = DISCORD_FILES_PER_MESSAGE_MAX - draftFiles(channelId).length;
  const fitting = files.map(savedDraftFile).filter((f) => uploadable(f.file, limit));
  const added = fitting.slice(0, Math.max(0, room)).map(toDraftFile);
  if (added.length) startDraftUploads(channelId, added);
  setDrafts(channelId, 'files', (fs) => [...fs, ...added]);
  setDrafts(
    channelId,
    'error',
    fitting.length < files.length
      ? `Discord takes files up to ${Math.round(limit / BYTES_PER_MB)} MB here.`
      : added.length < fitting.length
        ? `Discord takes up to ${DISCORD_FILES_PER_MESSAGE_MAX} files per message.`
        : null,
  );
  saveFiles(channelId);
}

/** The file a long paste becomes, named and typed as Discord's. */
const LONG_PASTE_NAME = 'message.txt';
const LONG_PASTE_TYPE = 'text/plain';

/**
 * Attaches a plain-text paste as message.txt when it would push the field past Discord's message limit, as Discord does
 * (it converts at 4000, Nitro's limit; the field here holds DISCORD_TEXT_MAX). True when it took the paste; the field's
 * own paste is then prevented. A paste carrying files is left to the caller.
 */
export function attachLongPaste(channelId: string, e: ClipboardEvent, field: Pick<HTMLInputElement, 'value' | 'selectionStart' | 'selectionEnd'> = e.currentTarget as HTMLInputElement): boolean {
  const data = e.clipboardData;
  if (!data || data.files.length) return false;
  const pasted = data.getData(LONG_PASTE_TYPE);
  const replaced = (field.selectionEnd ?? 0) - (field.selectionStart ?? 0);
  if (field.value.length - replaced + pasted.length <= DISCORD_TEXT_MAX) return false;
  e.preventDefault();
  attachFiles(channelId, [new File([pasted], LONG_PASTE_NAME, { type: LONG_PASTE_TYPE })]);
  return true;
}

/** Keeps the file's options with its bytes in IndexedDB. */
export function setFileOptions(channelId: string, id: number, options: FileOptions): void {
  const file = draftFiles(channelId).find((f) => f.id === id);
  if (!file) return;
  if (file.description !== options.description || file.spoiler !== options.spoiler) abandonDraftUpload(file);
  setDrafts(channelId, 'files', (f) => f.id === id, { description: options.description, spoiler: options.spoiler });
  saveFiles(channelId);
}

export function removeFile(channelId: string, id: number): void {
  const f = draftFiles(channelId).find((x) => x.id === id);
  if (f) {
    abandonDraftUpload(f);
    revoke(f);
  }
  setDrafts(channelId, 'files', (fs) => fs.filter((x) => x.id !== id));
  saveFiles(channelId);
}

/** Empties and returns the draft; sending transfers its uploads, while other clears abandon them. */
export function takeDraft(channelId: string, reply: ArchiveMessage | null, sending = false): SavedDraft {
  ensure(channelId);
  const taken = snapshotDraft(channelId, reply);
  draftFiles(channelId).forEach((file) => {
    if (!sending) abandonDraftUpload(file);
    revoke(file);
  });
  if (sending) clearTypingThrottle(channelId);
  setDrafts(channelId, { text: '', files: [], error: null });
  picked.delete(channelId);
  mentioned.delete(channelId);
  saveTextNow(channelId);
  saveFiles(channelId);
  return taken;
}

/** A send snapshot without emptying the field; scheduled sends keep it until Discord accepts. */
export function snapshotDraft(channelId: string, reply: ArchiveMessage | null): SavedDraft {
  return { text: draftText(channelId), files: draftFiles(channelId).map(savedDraftFile), emoji: emojiEntries(channelId), mentions: mentionEntries(channelId), reply };
}

/** Puts a message that came back unsent into the channel's draft (Edit); false when the draft has something new in it. */
export function restoreDraft(channelId: string, d: SavedDraft): boolean {
  if (!isDraftEmpty(channelId)) return false;
  picked.set(channelId, new Map(d.emoji));
  mentioned.set(channelId, new Map(d.mentions));
  setDrafts(channelId, { text: d.text, files: d.files.map(toDraftFile), error: null });
  if (d.reply) restoreReply(d.reply);
  saveTextNow(channelId);
  saveFiles(channelId);
  return true;
}

// Brings back the drafts kept before a reload, text and files each as its scan answers; a part changed since stays as it is.
void idbEntries<SavedText>(TEXT_KEY).then((texts) => {
  for (const [key, t] of texts) {
    const channelId = key.slice(TEXT_KEY.length);
    if (textSaved.has(channelId)) continue;
    ensure(channelId);
    picked.set(channelId, new Map(t.emoji));
    mentioned.set(channelId, new Map(t.mentions));
    setDrafts(channelId, 'text', t.text);
  }
});
void idbEntries<DraftFileInput[]>(FILES_KEY).then((files) => {
  for (const [key, fs] of files) {
    const channelId = key.slice(FILES_KEY.length);
    if (filesSaved.has(channelId)) continue;
    ensure(channelId);
    setDrafts(channelId, 'files', fs.map(toDraftFile));
  }
});
