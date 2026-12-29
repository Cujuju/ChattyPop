// Retains matching row identities across responses, preserving popup rows and avatars; the SDK's activeAfter keeps the pick.
import type { MentionCandidate } from '@shared/contract';
import { anyNameMatches } from '@shared/nameMatch';

/** Who a suggestion is: a person or role by id, @everyone or @here by kind. */
export const candidateKey = (c: MentionCandidate): string => ('id' in c ? `${c.kind}:${c.id}` : c.kind);

/** Checks whether a previous response row still matches `query`. */
export const stillMatches = (c: MentionCandidate, query: string): boolean =>
  anyNameMatches(query, c.kind === 'user' ? c.names : c.kind === 'role' ? [c.name] : [c.kind]);

/** Reuses unchanged candidate objects and returns `shown` when identical, preserving list identity and highlight during refresh. */
export function keepShown(shown: MentionCandidate[], next: MentionCandidate[]): MentionCandidate[] {
  const byKey = new Map(shown.map((c) => [candidateKey(c), c]));
  const kept = next.map((c) => {
    const old = byKey.get(candidateKey(c));
    return old && JSON.stringify(old) === JSON.stringify(c) ? old : c;
  });
  return kept.length === shown.length && kept.every((c, i) => c === shown[i]) ? shown : kept;
}
