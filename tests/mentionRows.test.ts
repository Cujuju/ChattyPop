// Mention rows preserve matching identities and remove stale matches across responses.
import { describe, expect, it, vi } from 'vitest';
import type { MentionCandidate } from '@shared/contract';

// A renderer module: imported by path so the node type-check doesn't follow the posting tier (it names DOM types).
const rowsPath = '../src/renderer/src/panels/chat/compose/mentionRows.ts';
const { candidateKey, keepShown, stillMatches } = (await import(rowsPath)) as {
  candidateKey(c: MentionCandidate): string;
  keepShown(shown: MentionCandidate[], next: MentionCandidate[]): MentionCandidate[];
  stillMatches(c: MentionCandidate, query: string): boolean;
};

const user = (id: string, name = id): MentionCandidate => ({ kind: 'user', id, name, username: id, avatar: null, names: [id, name] });

describe("the @ list's rows across answers", () => {
  it('keeps the shown object for a row still listed unchanged, and the shown list when nothing changed', () => {
    const shown = [user('a'), user('b'), { kind: 'everyone' } as MentionCandidate];
    const narrowed = keepShown(shown, [user('b'), { kind: 'everyone' }]);
    expect(narrowed[0]).toBe(shown[1]);
    expect(narrowed[1]).toBe(shown[2]);
    expect(keepShown(shown, [user('a'), user('b'), { kind: 'everyone' }])).toBe(shown);
  });

  it('takes the new object when a row changed (a nickname arrived)', () => {
    const shown = [user('a')];
    const next = keepShown(shown, [user('a', 'Alice')]);
    expect(next[0]).not.toBe(shown[0]);
    expect(next[0]).toMatchObject({ name: 'Alice' });
  });

  it('drops rows an earlier answer held that the newer text no longer matches, by any of their names', () => {
    const tom = { ...user('tom', 'Tomás'), names: ['tom', 'Tomás', 'Captain'] } as MentionCandidate;
    expect(stillMatches(tom, 'toma')).toBe(true);
    expect(stillMatches(tom, 'capt')).toBe(true);
    expect(stillMatches(tom, 'tox')).toBe(false);
    expect(stillMatches({ kind: 'role', id: 'r', name: 'Mods', color: null }, 'mo')).toBe(true);
    expect(stillMatches({ kind: 'here' }, 'ev')).toBe(false);
  });
});

describe("the @ list's highlight across answers", () => {
  it("keys a person by id, so the highlight (the SDK's activeAfter) follows them as a changed object", () => {
    expect(candidateKey(user('b', 'Bee'))).toBe(candidateKey(user('b')));
    expect(candidateKey(user('a'))).not.toBe(candidateKey(user('b')));
  });
});
