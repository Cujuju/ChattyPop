// The typing indicator's wording, Discord's: who is typing in a channel, as its clients phrase it.

/** Discord's client drops a typist this long after their last TYPING_START (clients send one about every 8–10 s). */
export const TYPING_TTL_MS = 10_000;
/** Typing on renews the indicator this long after the last: inside the TTL, as clients do (about every 8–10 s), so it doesn't lapse. */
export const TYPING_RENEW_MS = 8_000;
/** Renderer-side IPC coalesce window; stays well inside TYPING_TTL_MS - TYPING_RENEW_MS so main remains the single renewal source of truth. */
export const TYPING_IPC_COALESCE_MS = 1_000;
/** Named typists at most; beyond that Discord says "Several people". */
const NAMED_TYPISTS_MAX = 3;
/** Discord's word when no custom typing indicator applies. */
const DEFAULT_VERB = 'typing';

/** One person typing: their name, and their custom indicator's verb ("barking") when Discord sent one. */
export interface Typist {
  name: string;
  verb?: string;
}

/** The line's parts: names set in bold, the rest plain. */
export type TypingPart = { kind: 'name'; text: string } | { kind: 'text'; text: string };

/** Formats one/two/three/several typists; custom verbs apply only to sole typists. No typists yields empty text. */
export function typingParts(typists: readonly Typist[]): TypingPart[] {
  if (!typists.length) return [];
  if (typists.length > NAMED_TYPISTS_MAX) return [{ kind: 'text', text: `Several people are ${DEFAULT_VERB}…` }];
  const [only] = typists;
  if (typists.length === 1 && only) return [{ kind: 'name', text: only.name }, { kind: 'text', text: ` is ${only.verb ?? DEFAULT_VERB}…` }];
  const parts: TypingPart[] = [];
  typists.forEach((t, i) => {
    if (i > 0) parts.push({ kind: 'text', text: i === typists.length - 1 ? (typists.length > 2 ? ', and ' : ' and ') : ', ' });
    parts.push({ kind: 'name', text: t.name });
  });
  parts.push({ kind: 'text', text: ` are ${DEFAULT_VERB}…` });
  return parts;
}
