// The composer's typed slash and mention menus, on the SDK's typed-menu parts (its `:name` emoji menu is the SDK's).
import { menuSections, openCommandMenu, type MenuItem, type MenuSection } from '@/state/commands';
import { cancelMemberRequest, membersVersion, mentionSuggestions, requestMembers } from '@/state/mentions';
import { createTextMenu, createTypedToken } from '@/ui/typedMenus';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { typedBuiltin } from '@shared/compose';
import type { MentionCandidate } from '@shared/contract';
import { createEffect, createMemo, createResource, createSignal, on, type Accessor } from 'solid-js';
import { menuLines } from './CommandMenu';
import { candidateKey, keepShown, stillMatches } from './mentionRows';

/** The `/` menu: open while the whole text is a slash and a command name; closed once a built-in's text is being typed. */
export function createCommandMenu(o: { channelId: string; guildId: string; text: Accessor<string>; root: () => HTMLElement; pick: (item: MenuItem) => void }) {
  const [dismissed, setDismissed] = createSignal(false);
  const query = (): string | null => {
    const t = o.text();
    if (dismissed() || !/^\/[^\n]*$/.test(t)) return null;
    // `/shrug ` and on: the built-in is chosen and its message is being typed.
    return typedBuiltin(t) && /\s/.test(t) ? null : t.slice(1);
  };
  const sections = createMemo((): MenuSection[] => {
    const q = query();
    return q === null ? [] : menuSections(o.channelId, q);
  });
  createEffect(on(() => query() !== null, (open) => open && openCommandMenu(o.channelId, o.guildId)));
  createEffect(on(o.text, (t) => !t.startsWith('/') && setDismissed(false)));
  const menu = createTextMenu(() => query() !== null, createMemo(() => menuLines(sections())), o.root, o.pick, () => setDismissed(true));
  return { ...menu, query, sections };
}

/** An `@name` being typed at the caret; a bare `@` lists the channel's recent speakers, as in Discord. */
const MENTION_TYPED = /(?:^|\s)@([^\s@]*)$/;

/** Suggests channel mentions at the caret; selection replaces the typed token. */
export function createMentionSuggest(o: { channelId: string; guildId: string; text: Accessor<string>; caret: Accessor<number>; root: () => HTMLElement; pick: (c: MentionCandidate, from: number, to: number) => void }) {
  const token = createTypedToken(MENTION_TYPED, o.text, o.caret);
  const query = createMemo(() => token.active()?.query);
  createEffect(on(query, (q) => (q === undefined ? cancelMemberRequest() : requestMembers(o.guildId, q))));
  onCleanup(cancelMemberRequest);
  // Read again when members arrive (the answer to that request among them); one lookup per text and member change.
  const [found] = createResource(
    () => {
      const q = query();
      return q === undefined ? undefined : { query: q, version: membersVersion(o.guildId) };
    },
    async ({ query: q }) => ({ query: q, list: await mentionSuggestions(o.channelId, q) }),
  );
  // Keeps previous results while loading, removes rows no longer matching, and preserves matching row objects to avoid avatar redraws.
  const items = createMemo((shown: MentionCandidate[]): MentionCandidate[] => {
    const q = query();
    const answer = found.latest;
    if (q === undefined || !answer) return [];
    return keepShown(shown, answer.query === q ? answer.list : answer.list.filter((c) => stillMatches(c, q)));
  }, []);
  const open = (): boolean => items().length > 0;
  const pick = (c: MentionCandidate): void => o.pick(c, token.active()!.from, o.caret());
  const menu = createTextMenu(open, items, o.root, pick, token.dismiss, { query, key: candidateKey });
  return { ...menu, open, pick };
}
