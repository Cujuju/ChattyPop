// Posting actions: each shows only while posting is unlocked and its own rule allows it, and runs its own handler.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveAttachment, ArchiveMessage } from '@shared/contract';

/** The lock, the rules that say yes, and the handlers run, by name. */
const host = vi.hoisted(() => ({ unlocked: true, allowed: new Set<string>(), ran: [] as string[] }));
const { rule, action } = vi.hoisted(() => ({
  rule: (name: string) => () => host.allowed.has(name),
  action: (name: string) => (...args: { id: string }[]) => void host.ran.push(`${name} ${args.at(-1)!.id}`),
}));
const STATE = '../src/renderer/src/state';
vi.mock('../src/renderer/src/state/posting', () => ({ postingUnlocked: () => host.unlocked }));
vi.mock('../src/renderer/src/state/reply', () => ({ canReply: rule('canReply'), startReply: action('startReply') }));
vi.mock('../src/renderer/src/state/forward', () => ({ canForward: rule('canForward'), startForward: action('startForward') }));
vi.mock('../src/renderer/src/state/ownMessages', () => ({ canEdit: rule('canEdit'), canDelete: rule('canDelete'), startEdit: action('startEdit'), deleteMessage: action('deleteMessage') }));
vi.mock('../src/renderer/src/state/ownAttachments', () => ({ canChangeAttachment: rule('canChangeAttachment'), modifyAttachment: action('modifyAttachment'), deleteAttachment: action('deleteAttachment') }));

type Item = { label: string; danger?: boolean; run(): void };
// A renderer module: imported by path so the node type-check doesn't follow it (it names DOM types).
const { POSTING_ACTIONS, postingMenuItems, attachmentPostingItem } = (await import(`${STATE}/postingActions`)) as {
  POSTING_ACTIONS: Record<string, { shown(m: ArchiveMessage): boolean; run(m: ArchiveMessage): void }>;
  postingMenuItems(group: 'respond' | 'delete', m: ArchiveMessage): Item[];
  attachmentPostingItem(id: 'edit' | 'delete', m: ArchiveMessage, a: ArchiveAttachment): Item | null;
};

const message = { id: 'm' } as ArchiveMessage;
const attachment = { id: 'a' } as ArchiveAttachment;
const RULE = { edit: 'canEdit', reply: 'canReply', forward: 'canForward', delete: 'canDelete' } as const;
const RUN = { edit: 'startEdit', reply: 'startReply', forward: 'startForward', delete: 'deleteMessage' } as const;
const allow = (...rules: string[]): void => void (host.allowed = new Set(rules));
const labels = (group: 'respond' | 'delete'): string[] => postingMenuItems(group, message).map((i) => i.label);

beforeEach(() => {
  host.unlocked = true;
  host.ran = [];
  allow();
});

describe('posting actions', () => {
  it.each(Object.keys(RULE) as (keyof typeof RULE)[])('%s shows only under its own rule and runs its own action', (id) => {
    allow(RULE[id]);
    expect(Object.keys(POSTING_ACTIONS).filter((other) => POSTING_ACTIONS[other]!.shown(message))).toEqual([id]);
    POSTING_ACTIONS[id]!.run(message);
    expect(host.ran).toEqual([`${RUN[id]} m`]);
  });

  it('fill the menu in order, each where its rule allows, only Delete as dangerous', () => {
    allow(...Object.values(RULE));
    expect([labels('respond'), labels('delete')]).toEqual([['Edit', 'Reply', 'Forward'], ['Delete']]);
    expect([...postingMenuItems('respond', message), ...postingMenuItems('delete', message)].filter((i) => i.danger).map((i) => i.label)).toEqual(['Delete']);
    allow('canForward');
    expect([labels('respond'), labels('delete')]).toEqual([['Forward'], []]);
  });

  it("offer an attachment's Edit and Delete only while the owner may change it", () => {
    expect(attachmentPostingItem('edit', message, attachment)).toBeNull();
    allow('canChangeAttachment');
    const items = (['edit', 'delete'] as const).map((id) => attachmentPostingItem(id, message, attachment)!);
    expect(items.map((i) => [i.label, !!i.danger])).toEqual([['Edit attachment', false], ['Delete attachment', true]]);
    items.forEach((i) => i.run());
    expect(host.ran).toEqual(['modifyAttachment a', 'deleteAttachment a']);
  });

  it('are all absent while posting is locked, whatever the rules say', () => {
    allow(...Object.values(RULE), 'canChangeAttachment');
    host.unlocked = false;
    expect([labels('respond'), labels('delete')]).toEqual([[], []]);
    expect(Object.values(POSTING_ACTIONS).some((a) => a.shown(message))).toBe(false);
    expect([attachmentPostingItem('edit', message, attachment), attachmentPostingItem('delete', message, attachment)]).toEqual([null, null]);
  });
});
