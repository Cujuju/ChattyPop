// `:name` emoji suggestions offer custom emoji sendable in every server a field's text may go to; a rule's places name them.
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { planPerks, type ExpressionCatalog } from '@shared/compose';
import { DM_GUILD_ID } from '@shared/discord';
import type { GuildEmoji } from '@shared/emoji';
import { placesGuilds } from '@shared/rules';

// Uses Solid's browser runtime so resources and memos run as in a window.
vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
vi.mock('solid-js/store', () => createRequire(import.meta.url)('solid-js/store/dist/store.cjs') as Record<string, unknown>);

const env = vi.hoisted(() => ({ catalog: null as ExpressionCatalog | null }));
vi.mock('@/api', () => ({
  api: {
    discord: { expressions: async () => env.catalog },
    core: { ownEmoji: async () => [] },
  },
}));
vi.mock('@plugin-sdk/renderer/settings', () => ({ createSetting: (_key: string, init: unknown) => [() => init, async () => undefined] }));
vi.mock('../src/renderer/src/state/events', () => ({ onAppEvent: () => undefined }));
vi.mock('../src/renderer/src/state/dialogs', () => ({ failureNotice: () => () => undefined }));

// Renderer modules: imported by path so the node type-check doesn't follow them.
const expressionsPath = '../src/renderer/src/state/expressions';
const menusPath = '../src/renderer/src/ui/typedMenus';
const { emojiSuggestions, loadExpressions } = (await import(expressionsPath)) as {
  emojiSuggestions(where: string | readonly string[], query: string): { name: string }[];
  loadExpressions(guildId: string): void;
};
const { activeAfter } = (await import(menusPath)) as { activeAfter<T>(next: readonly T[], held: T | undefined, key: (item: T) => string): number };

const G1 = '100000000000000001';
const G2 = '100000000000000002';
const emoji = (id: string, guildId: string, name: string): GuildEmoji => ({ id, guildId, name, animated: false });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));

async function catalogWith(premiumType: number): Promise<void> {
  env.catalog = { emojis: [emoji('300000000000000001', G1, 'party_one'), emoji('300000000000000002', G2, 'party_two')], stickers: [], packs: [], perks: planPerks(premiumType) };
  loadExpressions(G1);
  await settle();
}

describe('emoji suggestions for where the text goes', () => {
  it('without a plan, a server’s own emoji only there; across servers or in DMs, none', async () => {
    await catalogWith(0);
    expect(emojiSuggestions(G1, 'party').map((s) => s.name)).toEqual(['party_one']);
    expect(emojiSuggestions([G1, G2], 'party')).toEqual([]);
    expect(emojiSuggestions([G1, DM_GUILD_ID], 'party')).toEqual([]);
    expect(emojiSuggestions([], 'party')).toEqual([]);
  });

  it('a plan that sends emoji anywhere offers every server’s, wherever it goes', async () => {
    await catalogWith(2);
    expect(emojiSuggestions([G1, G2, DM_GUILD_ID], 'party').map((s) => s.name)).toEqual(['party_one', 'party_two']);
  });
});

describe("a rule's places as servers", () => {
  const known = { guildIds: [G1], guildOf: (id: string) => (id === '200000000000000001' ? G1 : undefined) };
  it('picked servers and picked channels’ servers; a channel not known counts as DMs', () => {
    expect(placesGuilds({ guildIds: [G2], channelIds: ['200000000000000001'] }, known)).toEqual([G2, G1]);
    expect(placesGuilds({ channelIds: ['200000000000000009'] }, known)).toEqual([DM_GUILD_ID]);
  });

  it('a rule for everywhere covers every known server and DMs', () => {
    expect(placesGuilds(undefined, known)).toEqual([G1, DM_GUILD_ID]);
    expect(placesGuilds({ guildIds: [], channelIds: [] }, known)).toEqual([G1, DM_GUILD_ID]);
  });
});

describe('a typed menu’s highlighted row', () => {
  const key = (s: string): string => s;
  it('follows the held row while it is listed, else returns to the top', () => {
    expect(activeAfter(['a', 'b', 'c'], 'b', key)).toBe(1);
    expect(activeAfter(['a', 'c'], 'b', key)).toBe(0);
    expect(activeAfter(['a', 'b'], undefined, key)).toBe(0);
  });
});
