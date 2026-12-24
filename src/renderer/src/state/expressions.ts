// What the composer's pickers offer: every server's emoji and stickers and Discord's sticker packs (main, from the live
// client), Unicode emoji (emojibase, loaded on first use) and GIF search.
import { batchWrites, containedRoot } from '@plugin-sdk/renderer/containment';
import { api } from '@/api';
import { createEffect, createResource, createSignal, untrack, type ResourceFetcherInfo } from 'solid-js';
import { canUseEmoji, type ExpressionCatalog, type Gif } from '@shared/compose';
import { isFavoriteEmoji, withFavoriteEmoji, type FavoriteEmoji, type GuildEmoji } from '@shared/emoji';
import { onAppEvent } from './events';
import { createSetting } from '@plugin-sdk/renderer/settings';
import { SETTINGS_KEYS } from '@shared/settings';
import { stringsOr } from '@shared/normalize';
import { keepUnchanged } from '@shared/sameItems';
import { systemVersion } from '@shared/systemVersion';
import { failureNotice } from './dialogs';

const RECENT_EMOJI_MAX = 128;
const [recentEmoji, setRecentEmoji] = createSetting<string[]>(SETTINGS_KEYS.recentEmoji, [], (v) => [...new Set(stringsOr([])(v))].slice(0, RECENT_EMOJI_MAX));
export { recentEmoji };
/** Choosing an emoji raises it in favorites without changing the owner's Discord favorite membership. */
export function recordEmojiPick(pick: { custom: GuildEmoji } | { unicode: string }): void {
  const key = 'custom' in pick ? pick.custom.id : pick.unicode;
  void setRecentEmoji([key, ...recentEmoji().filter((k) => k !== key)]).catch(failureNotice("Couldn't save recent emoji"));
}

/** Each picker opening asks again (a new object), so emoji added since show up; main answers from memory. */
const [catalogRequest, setCatalogRequest] = createSignal<{ guildId: string } | null>(null);
/** A reloaded catalog whose unchanged emoji and stickers are `prev`'s own objects: the pickers key their cells by them, so a reload rebuilds only what changed. */
const refreshed = (prev: ExpressionCatalog | undefined, next: ExpressionCatalog): ExpressionCatalog => ({
  ...next,
  emojis: keepUnchanged(prev?.emojis, next.emojis),
  stickers: keepUnchanged(prev?.stickers, next.stickers),
  packs: keepUnchanged(prev?.packs, next.packs),
});
export const [expressionCatalog, { mutate: mutateCatalog }] = containedRoot(() => createResource(catalogRequest, async (r, info: ResourceFetcherInfo<ExpressionCatalog>) =>
  refreshed(info.value, await api.discord.expressions(r.guildId)),
));
/** Emoji in the "Frequently used" row: two picker rows' worth, as Discord shows. */
const FREQUENT_EMOJI_MAX = 22;
/** Refreshes frequently used emoji with catalog reloads, including just-sent messages. Excludes Unicode glyphs unavailable on this machine. */
export const [frequentEmoji, { mutate: mutateFrequentEmoji, refetch: refetchFrequentEmoji }] = containedRoot(() => createResource(catalogRequest, async () =>
  (await api.core.ownEmoji(FREQUENT_EMOJI_MAX)).filter((e) => !('unicode' in e) || canDraw(e.unicode)),
));
// Counted over visible messages only: a server hidden since leaves the row at once.
onAppEvent('privacy-changed', () => batchWrites(() => {
  if (!untrack(catalogRequest)) return;
  mutateFrequentEmoji(undefined);
  void refetchFrequentEmoji(false); // false replaces even a read begun in this microtask
}));
/** Returns undefined for failed resources to avoid Solid latest rethrowing across sibling sections. Each section displays its own error. */
export const loaded = <T,>(r: { error: unknown; latest: T | undefined }): T | undefined => (r.error ? undefined : r.latest);

/** A pick as Discord's favorites name it; null for a Unicode emoji without a shortcode, a name Discord could store. */
export function favoriteEmojiOf(pick: { custom: GuildEmoji } | { unicode: string }): FavoriteEmoji | null {
  if ('custom' in pick) return { id: pick.custom.id };
  for (const g of loaded(unicodeEmoji) ?? []) {
    const e = g.emojis.find((x) => x.emoji === pick.unicode);
    if (e) return e.shortcodes.length ? { names: e.shortcodes } : null;
  }
  return null;
}

export const isFavorite = (emoji: FavoriteEmoji): boolean => isFavoriteEmoji(loaded(expressionCatalog)?.emojiPicker?.favorites ?? [], emoji);

const setFavorites = (next: (favorites: string[]) => string[]): void => void mutateCatalog((c) =>
  c?.emojiPicker ? { ...c, emojiPicker: { ...c.emojiPicker, favorites: next(c.emojiPicker.favorites) } } : c);

/** Adds or removes a Discord favorite: the pickers show it at once, then hold Discord's answer; a refusal reloads them. */
export async function setEmojiFavorite(emoji: FavoriteEmoji, favorite: boolean): Promise<void> {
  setFavorites((list) => withFavoriteEmoji(list, emoji, favorite));
  try {
    const held = await api.discord.setEmojiFavorite({ emoji, favorite });
    setFavorites(() => held);
  } catch (err) {
    const asked = untrack(catalogRequest);
    if (asked) loadExpressions(asked.guildId);
    throw err;
  }
}

/** Loads (or refreshes) the pickers' catalog for a channel of `guildId`. */
export const loadExpressions = (guildId: string): void => void setCatalogRequest({ guildId });
/** Loads the catalog for `guildId` unless it was last asked for that server: for views drawn often (a hover bar). */
export const ensureExpressions = (guildId: string): void => {
  if (untrack(catalogRequest)?.guildId !== guildId) loadExpressions(guildId);
};

export const searchGifs = (query: string): Promise<Gif[]> => api.discord.gifs(query);

export interface UnicodeEmoji {
  emoji: string;
  label: string;
  /** Discord-style names (joypixels shortcodes), first one shown. */
  shortcodes: string[];
  /** Lower-case words searched: label, tags and shortcodes. */
  search: string;
}

export interface UnicodeGroup {
  name: string;
  emojis: UnicodeEmoji[];
}

/** The emojibase fields read (its CompactEmoji). */
interface RawEmoji {
  unicode: string;
  label: string;
  hexcode: string;
  group?: number;
  order?: number;
  tags?: string[];
}
interface RawGroups {
  groups: { key: string; message: string; order: number }[];
}

/** Skin-tone swatches and hair parts: pieces of other emoji, which Discord's picker doesn't list. */
const COMPONENT_GROUP_KEY = 'component';
/** Canvas size an emoji is drawn at to test it; large enough to see colour, small enough to read back quickly. */
const PROBE_PX = 24;
/** Wider than this many single emoji: the font drew a sequence as its separate parts. */
const MAX_GLYPH_WIDTHS = 1.5;
/** Emoji tested per task: drawing one costs ~0.25 ms (measured on Windows 10), so ~25 ms, then the UI gets a turn. */
const PROBES_PER_TASK = 100;
/** Versioned localStorage key for cached undrawable Unicode emoji hexcodes. */
export const EMOJI_PROBE_CACHE_KEY = 'cp:unicode-emoji-undrawable:v1';
/** Baseline Unicode 6.1 glyph every emoji font supports; failing this aborts cache writes to prevent poisoning on a bad canvas read. */
const BASELINE_EMOJI = '😀';

interface EmojiProbeCache {
  sig: string;
  hexcodes: readonly string[];
}

/**
 * Cache signature invalidating on browser/Chromium, host OS version (Electron windows), `--cp-font-sans`, or dataset size.
 * Residual: standalone browser/phone pages have no OS version global, so their cache invalidates on browser/font/dataset changes.
 */
export function emojiProbeSignature(datasetLength: number): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const os = systemVersion();
  const font = typeof document !== 'undefined' && typeof getComputedStyle === 'function'
    ? getComputedStyle(document.documentElement).getPropertyValue('--cp-font-sans').trim()
    : '';
  return JSON.stringify([ua, os, font, datasetLength]);
}

function readUndrawableCache(sig: string): ReadonlySet<string> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(EMOJI_PROBE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EmojiProbeCache> | null;
    if (!parsed || parsed.sig !== sig || !Array.isArray(parsed.hexcodes) || !parsed.hexcodes.every((h) => typeof h === 'string')) {
      return null;
    }
    return new Set(parsed.hexcodes);
  } catch {
    return null;
  }
}

function writeUndrawableCache(sig: string, hexcodes: readonly string[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(EMOJI_PROBE_CACHE_KEY, JSON.stringify({ sig, hexcodes } satisfies EmojiProbeCache));
  } catch {
    // Restricted storage or quota failure; next cold start will probe again.
  }
}

/** Checks single-glyph emoji font support; returns null if a 2D canvas context is unavailable. */
function drawableTest(): ((emoji: string) => boolean) | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PROBE_PX * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.font = `${PROBE_PX}px ${getComputedStyle(document.documentElement).getPropertyValue('--cp-font-sans')}`;
  ctx.textBaseline = 'top';
  const draw = (text: string): Uint8ClampedArray => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillText(text, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const oneGlyph = ctx.measureText('😀').width;
  // No font has a glyph for a noncharacter: this is how a missing glyph looks.
  const missing = draw('\u{10FFFF}');
  return (emoji) => ctx.measureText(emoji).width <= oneGlyph * MAX_GLYPH_WIDTHS && draw(emoji).some((v, i) => v !== missing[i]);
}

let drawable: (((emoji: string) => boolean) | null) | undefined;
/** drawableTest, made once: the font doesn't change while the app runs. */
function getDrawableTest(): ((emoji: string) => boolean) | null {
  if (drawable === undefined) drawable = drawableTest();
  return drawable;
}
export const canDraw = (emoji: string): boolean => getDrawableTest()?.(emoji) ?? true;

/** Builds grouped Unicode emoji using cached undrawable hexcodes on hit, or probing and caching on miss. */
export async function buildUnicodeGroups(
  data: readonly RawEmoji[],
  shortcodes: Readonly<Record<string, string | string[]>>,
  messages: RawGroups,
  probeFactory: () => ((emoji: string) => boolean) | null = getDrawableTest,
): Promise<UnicodeGroup[]> {
  const groups = [...messages.groups].sort((a, b) => a.order - b.order).filter((g) => g.key !== COMPONENT_GROUP_KEY);
  const byGroup = new Map<number, UnicodeEmoji[]>(groups.map((g) => [g.order, []]));
  const sorted = [...data].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const sig = emojiProbeSignature(data.length);
  const cachedUndrawable = readUndrawableCache(sig);
  if (cachedUndrawable !== null) {
    for (const e of sorted) {
      const list = e.group === undefined ? undefined : byGroup.get(e.group);
      if (!list || cachedUndrawable.has(e.hexcode)) continue;
      const codes = [shortcodes[e.hexcode] ?? []].flat();
      list.push({ emoji: e.unicode, label: e.label, shortcodes: codes, search: [e.label, ...(e.tags ?? []), ...codes].join(' ').toLowerCase() });
    }
    return groups.map((g) => ({ name: g.message, emojis: byGroup.get(g.order)! })).filter((g) => g.emojis.length);
  }
  const test = probeFactory();
  const undrawable: string[] = [];
  for (const [i, e] of sorted.entries()) {
    if (test && i > 0 && i % PROBES_PER_TASK === 0) await new Promise((r) => setTimeout(r));
    const list = e.group === undefined ? undefined : byGroup.get(e.group);
    if (!list) continue;
    if (test && !test(e.unicode)) {
      undrawable.push(e.hexcode);
      continue;
    }
    const codes = [shortcodes[e.hexcode] ?? []].flat();
    list.push({ emoji: e.unicode, label: e.label, shortcodes: codes, search: [e.label, ...(e.tags ?? []), ...codes].join(' ').toLowerCase() });
  }
  if (test && test(BASELINE_EMOJI)) writeUndrawableCache(sig, undrawable);
  return groups.map((g) => ({ name: g.message, emojis: byGroup.get(g.order)! })).filter((g) => g.emojis.length);
}

async function loadUnicodeEmoji(): Promise<UnicodeGroup[]> {
  const [data, shortcodes, messages] = await Promise.all([
    import('emojibase-data/en/compact.json').then((m) => m.default as unknown as RawEmoji[]),
    import('emojibase-data/en/shortcodes/joypixels.json').then((m) => m.default as unknown as Record<string, string | string[]>),
    import('emojibase-data/en/messages.json').then((m) => m.default as unknown as RawGroups),
  ]);
  return buildUnicodeGroups(data, shortcodes, messages);
}

const [unicodeWanted, setUnicodeWanted] = createSignal(false);
/** Unicode emoji by group, loaded the first time the emoji picker opens. */
export const [unicodeEmoji] = containedRoot(() => createResource(unicodeWanted, loadUnicodeEmoji));
export const loadUnicodeEmojiData = (): void => void setUnicodeWanted(true);

/** Loads the pickers' emoji for the open channel's server (`guildId`) ahead of any picker, which then opens with them ready. Owner-scoped. */
export function preloadExpressions(guildId: () => string | undefined): void {
  createEffect(() => {
    const id = guildId();
    if (id === undefined) return;
    ensureExpressions(id);
    loadUnicodeEmojiData();
  });
}

/** A `:name` suggestion while typing: a custom emoji the plan can send here, or a Unicode emoji by its shortcode. */
export type EmojiSuggestion = { custom: GuildEmoji; name: string } | { unicode: string; name: string };

/** Letters typed after a colon before suggestions show, as in Discord. */
export const EMOJI_SUGGEST_MIN_CHARS = 2;
/** Suggestions listed; typing more narrows them. */
const EMOJI_SUGGESTIONS_MAX = 10;

/** Colon search ranks prefix matches, frequency, custom then Unicode. Custom emoji must be sendable in every server of `where`; none listed offers none. */
export function emojiSuggestions(where: string | readonly string[], query: string): EmojiSuggestion[] {
  const q = query.toLowerCase();
  const places = typeof where === 'string' ? [where] : where;
  const catalog = loaded(expressionCatalog);
  const custom: EmojiSuggestion[] = (catalog?.emojis ?? [])
    .filter((e) => e.name.toLowerCase().includes(q) && places.length > 0 && places.every((g) => canUseEmoji(e, g, catalog!.perks)))
    .map((e) => ({ custom: e, name: e.name }));
  const unicode: EmojiSuggestion[] = (loaded(unicodeEmoji) ?? []).flatMap((g) =>
    g.emojis.flatMap((e) => {
      const name = e.shortcodes.find((s) => s.includes(q));
      return name ? [{ unicode: e.emoji, name }] : [];
    }),
  );
  const used = (loaded(frequentEmoji) ?? []).map((f) => ('unicode' in f ? f.unicode : f.custom.id));
  const rank = (s: EmojiSuggestion): number => {
    const at = used.indexOf('custom' in s ? s.custom.id : s.unicode);
    return at < 0 ? used.length : at;
  };
  const starts = (s: EmojiSuggestion): number => Number(!s.name.toLowerCase().startsWith(q));
  // A stable sort keeps custom ahead of Unicode among equals.
  return [...custom, ...unicode].sort((a, b) => starts(a) - starts(b) || rank(a) - rank(b)).slice(0, EMOJI_SUGGESTIONS_MAX);
}
