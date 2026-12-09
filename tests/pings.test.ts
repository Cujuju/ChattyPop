import { describe, expect, it } from 'vitest';
import { pingsOwner, type MessagePings } from '@shared/pings';

const OWNER = '300000000000000001';
const MY_ROLE = '400000000000000001';
const OTHER_ROLE = '400000000000000002';
const none: MessagePings = { mentionIds: [], mentionRoleIds: [], mentionsEveryone: false };
const owner = { id: OWNER, roles: [MY_ROLE] };

describe("whether a server message pings the owner (the Archive's highlight and the sidebar's counts)", () => {
  it('pings for their @mention, one of their roles, or @everyone / @here', () => {
    expect(pingsOwner({ ...none, mentionIds: [OWNER] }, owner)).toBe(true);
    expect(pingsOwner({ ...none, mentionRoleIds: [OTHER_ROLE, MY_ROLE] }, owner)).toBe(true);
    expect(pingsOwner({ ...none, mentionsEveryone: true }, owner)).toBe(true);
  });

  it("doesn't ping for another role, another user, or nothing", () => {
    expect(pingsOwner({ ...none, mentionRoleIds: [OTHER_ROLE] }, owner)).toBe(false);
    expect(pingsOwner({ ...none, mentionIds: ['300000000000000002'] }, owner)).toBe(false);
    expect(pingsOwner(none, owner)).toBe(false);
  });

  it('leaves out role and everyone pings their server settings suppress, never their @mention', () => {
    const suppressed = { ...owner, suppressRoles: true, suppressEveryone: true };
    expect(pingsOwner({ ...none, mentionRoleIds: [MY_ROLE] }, suppressed)).toBe(false);
    expect(pingsOwner({ ...none, mentionsEveryone: true }, suppressed)).toBe(false);
    expect(pingsOwner({ ...none, mentionIds: [OWNER] }, suppressed)).toBe(true);
  });

  it('pings by role or @everyone only, before the account is known', () => {
    const unknown = { id: null, roles: [MY_ROLE] };
    expect(pingsOwner({ ...none, mentionIds: [OWNER] }, unknown)).toBe(false);
    expect(pingsOwner({ ...none, mentionRoleIds: [MY_ROLE] }, unknown)).toBe(true);
  });
});
