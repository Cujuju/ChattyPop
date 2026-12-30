// The owner's posting actions on a message and its attachments, shared by the hover bar and the message menu: label, icon,
// eligibility and handler. None is offered while posting is locked.
import type { ArchiveAttachment, ArchiveMessage } from '@shared/contract';
import type { SolidIconName } from '@/ui/solidIcons';
import { canForward, startForward } from './forward';
import { canChangeAttachment, deleteAttachment, modifyAttachment } from './ownAttachments';
import { canDelete, canEdit, deleteMessage, startEdit } from './ownMessages';
import { postingUnlocked } from './posting';
import { canReply, startReply } from './reply';
import type { IconName, MenuItem } from './ui';

/** The actions on the hover bar; the menu also offers Delete. */
export type HoverActionId = 'edit' | 'reply' | 'forward';
export type PostingActionId = HoverActionId | 'delete';

export interface PostingAction {
  label: string;
  icon: IconName;
  /** Whether `m` offers the action now. */
  shown(m: ArchiveMessage): boolean;
  run(m: ArchiveMessage): void;
  /** Destructive: the menu draws it in the danger colour. */
  danger?: true;
}
/** A hover-bar action: its icon is one the bar's solid set has too. */
type HoverAction = PostingAction & { icon: SolidIconName & IconName };

/** `can` while posting is unlocked. */
const unlocked = (can: (m: ArchiveMessage) => boolean) => (m: ArchiveMessage): boolean => postingUnlocked() && can(m);

export const POSTING_ACTIONS: Readonly<Record<HoverActionId, HoverAction> & Record<'delete', PostingAction>> = {
  edit: { label: 'Edit', icon: 'edit', shown: unlocked(canEdit), run: startEdit },
  reply: { label: 'Reply', icon: 'reply', shown: unlocked(canReply), run: startReply },
  forward: { label: 'Forward', icon: 'forward', shown: unlocked(canForward), run: startForward },
  // Opens the delete confirmation; the delete waits for it.
  delete: { label: 'Delete', icon: 'trash', shown: unlocked(canDelete), run: deleteMessage, danger: true },
};

/** The message menu's posting groups, each with its actions in order. */
const MENU_GROUPS = { respond: ['edit', 'reply', 'forward'], delete: ['delete'] } as const satisfies Record<string, readonly PostingActionId[]>;

/** Menu group `group`'s items for `m`: those it offers now. */
export const postingMenuItems = (group: keyof typeof MENU_GROUPS, m: ArchiveMessage): MenuItem[] =>
  MENU_GROUPS[group].map((id): PostingAction => POSTING_ACTIONS[id]).filter((a) => a.shown(m)).map((a) => ({ label: a.label, icon: a.icon, danger: a.danger, run: () => a.run(m) }));

/** An owned attachment's Edit or Delete, each opening its confirming dialog; null where the owner can't change it now. */
export function attachmentPostingItem(id: 'edit' | 'delete', m: ArchiveMessage, a: ArchiveAttachment): MenuItem | null {
  if (!postingUnlocked() || !canChangeAttachment(m, a)) return null;
  return id === 'edit'
    ? { label: 'Edit attachment', icon: 'edit', run: () => modifyAttachment(m, a) }
    : { label: 'Delete attachment', icon: 'trash', danger: true, run: () => deleteAttachment(m, a) };
}
