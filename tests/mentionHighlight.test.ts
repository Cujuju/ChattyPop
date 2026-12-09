// The Archive's mention highlight: the owner's @mention, @everyone, or a role they hold in the message's server, read
// again as their roles change.
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import type { ArchiveMessage } from '@shared/contract';

// Uses Solid's browser runtime so resources load as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);

const OWNER = '900000000000000001';
const [GUILD, OTHER_GUILD] = ['100000000000000001', '100000000000000002'];
const [GENERAL, ELSEWHERE, DM] = ['200000000000000001', '200000000000000002', '200000000000000003'];
const [MOD, MEMBER] = ['400000000000000001', '400000000000000002'];
let roles: Record<string, string[]> = { [GUILD]: [MOD] };
const namesChanged: (() => void)[] = [];
vi.mock('@/api', () => ({ api: { core: { ownRoles: () => Promise.resolve(roles) } } }));
vi.mock('../src/renderer/src/state/ownMessages', () => ({ selfId: () => OWNER }));
vi.mock('../src/renderer/src/state/directory', () => ({
  channelById: (id: string) => ({ [GENERAL]: { guildId: GUILD }, [ELSEWHERE]: { guildId: OTHER_GUILD }, [DM]: { guildId: '@me' } })[id],
}));
vi.mock('../src/renderer/src/state/events', () => ({ onArchiveChange: (_f: unknown, run: () => void) => void namesChanged.push(run) }));

// A renderer module: imported by path so the node type-check doesn't follow it.
const pingsPath = '../src/renderer/src/state/pings';
const { mentionsMe } = (await import(pingsPath)) as { mentionsMe(m: ArchiveMessage): boolean };

const settle = (): Promise<void> => new Promise((r) => setTimeout(r));
const message = (channelId: string, pings: Partial<Pick<ArchiveMessage, 'mentionIds' | 'mentionRoleIds' | 'mentionsEveryone'>>): ArchiveMessage =>
  ({ channelId, mentionIds: [], mentionRoleIds: [], mentionsEveryone: false, ...pings }) as ArchiveMessage;

describe('the Archive highlights a message that pings the owner', () => {
  it('for their @mention or @everyone, and a role they hold in that server only', async () => {
    await settle();
    expect(mentionsMe(message(GENERAL, { mentionIds: [OWNER] }))).toBe(true);
    expect(mentionsMe(message(DM, { mentionsEveryone: true }))).toBe(true);
    expect(mentionsMe(message(GENERAL, { mentionRoleIds: [MOD] }))).toBe(true);
    expect(mentionsMe(message(GENERAL, { mentionRoleIds: [MEMBER] }))).toBe(false);
    expect(mentionsMe(message(ELSEWHERE, { mentionRoleIds: [MOD] }))).toBe(false);
    expect(mentionsMe(message(GENERAL, {}))).toBe(false);
  });

  it('reads their roles again when members or roles change', async () => {
    roles = { [GUILD]: [MEMBER] };
    for (const run of namesChanged) run();
    await settle();
    expect(mentionsMe(message(GENERAL, { mentionRoleIds: [MOD] }))).toBe(false);
    expect(mentionsMe(message(GENERAL, { mentionRoleIds: [MEMBER] }))).toBe(true);
  });
});
