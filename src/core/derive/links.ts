import * as linkify from 'linkifyjs';
import { X_STATUS_PATH, type Platform } from '@shared/links';

export interface ExtractedLink {
  url: string;
  platform: Platform;
  title: string | null;
  description: string | null;
  thumbnailUrl: string | null;
  site: string | null;
}

interface RawEmbed {
  url?: string;
  title?: string;
  description?: string;
  provider?: { name?: string };
  thumbnail?: { url?: string; proxy_url?: string };
  image?: { url?: string; proxy_url?: string };
}

/** Maps hostname suffixes and known embed-fixer mirrors to platforms. Unlisted mirrors remain other links. */
const PLATFORM_HOSTS: [RegExp, Platform][] = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)(reddit\.com|redd\.it|vxreddit\.com|rxddit\.com)$/, 'reddit'],
  [/(^|\.)(x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)$/, 'x'],
  [/(^|\.)(instagram\.com|ddinstagram\.com|eeinstagram\.com)$/, 'instagram'],
  [/(^|\.)bsky\.app$/, 'bluesky'],
  [/(^|\.)(tiktok\.com|vxtiktok\.com|tnktok\.com)$/, 'tiktok'],
  [/(^|\.)twitch\.tv$/, 'twitch'],
  [/(^|\.)threads\.(net|com)$/, 'threads'],
];

/** Discord's own CDN/app links are attachments or jumps, not shared media. */
const IGNORED_HOSTS = /(^|\.)(discord\.com|discordapp\.com|discordapp\.net|discord\.gg)$/;

function classifyHost(host: string): Platform {
  return PLATFORM_HOSTS.find(([re]) => re.test(host))?.[1] ?? 'other';
}

export function classify(url: string): Platform {
  return classifyHost(new URL(url).hostname.toLowerCase());
}

/** Query params that choose what a page shows, per platform; everything else is sharing/tracking noise. */
const KEPT_PARAMS: Partial<Record<Platform, readonly string[]>> = {
  youtube: ['v', 'list', 'search_query', 'query', 'q', 'lb', 'video_ids'], x: ['q', 'text', 'screen_name', 'conversation'],
  reddit: ['q', 'url', 'f', 't'], tiktok: ['q'], instagram: ['q'],
};
/** Paths that name one video, photo or playlist, as POST_PATH does for X and Reddit posts. */
const ITEM_PATH: Partial<Record<Platform, RegExp>> = {
  youtube: /^\/(watch|playlist|shorts|live|embed)(\/|$)/, tiktok: /\/(video|photo)\/\d/, instagram: /\/(p|reel|reels|tv)\/[\w-]/,
};
/** Beside an item's path only YouTube's own ids choose the page: TikTok's `q` there is only the search that found it. */
const ITEM_PARAMS: Partial<Record<Platform, readonly string[]>> = { youtube: ['v', 'list'] };
const X_HOST = 'x.com';
const X_POST_PATH = '/i/status/';
/** A canonical X post link up to its id (normalizeUrl's form); fetched posts join to links on it. */
export const X_POST_URL_PREFIX = `https://${X_HOST}${X_POST_PATH}`;
/** Platforms whose links are canonicalized to one host so mirrors and short links dedupe. */
const CANONICAL_HOST: Partial<Record<Platform, string>> = {
  youtube: 'www.youtube.com',
  x: X_HOST,
  instagram: 'www.instagram.com',
  tiktok: 'www.tiktok.com',
  reddit: 'www.reddit.com',
};
const YOUTU_BE = /(^|\.)youtu\.be$/;
const REDD_IT = /^(www\.)?redd\.it$/;
/** Short-link hosts and mirrors: a lone path segment is a share code, which the canonical host resolves under /t/. */
const TIKTOK_SHARE = /^(vm|vt)\.tiktok\.com$|(^|\.)(vxtiktok|tnktok)\.com$/;
const SHARE_CODE_PATH = /^\/\w+\/?$/;
/** Hosts whose pages the canonical host serves too. Any other keeps its address: i.redd.it and help.x.com pages exist nowhere else. */
const ALIAS_HOSTS = [
  YOUTU_BE, REDD_IT, TIKTOK_SHARE,
  /^((www|m|mobile)\.)?(youtube|reddit|x|twitter|instagram|tiktok)\.com$/,
  // Reddit's older and compact layouts, and its two-letter language hosts.
  /^(old|new|np|amp|i|[a-z]{2})\.reddit\.com$/,
  /(^|\.)(vxreddit|rxddit|fxtwitter|vxtwitter|fixupx|ddinstagram|eeinstagram)\.com$/,
];
export { X_STATUS_PATH };
/** Canonicalizes post URLs across slugs, prefixes and fixer mirrors. X and Reddit use post ids; unresolved Reddit share codes remain separate. */
const POST_PATH: Partial<Record<Platform, { re: RegExp; path: (id: string) => string }>> = {
  x: { re: X_STATUS_PATH, path: (id) => `${X_POST_PATH}${id}` },
  reddit: { re: /\/comments\/([a-z0-9]+)/i, path: (id) => `/comments/${id.toLowerCase()}` },
};

function canonicalUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const platform = classifyHost(u.hostname);
    u.hash = '';
    const alias = ALIAS_HOSTS.some((re) => re.test(u.hostname));
    if (YOUTU_BE.test(u.hostname)) {
      u.searchParams.set('v', u.pathname.slice(1));
      u.pathname = '/watch';
    }
    if (REDD_IT.test(u.hostname)) u.pathname = `/comments${u.pathname}`;
    if (TIKTOK_SHARE.test(u.hostname) && SHARE_CODE_PATH.test(u.pathname)) u.pathname = `/t${u.pathname}`;
    const rule = POST_PATH[platform];
    const post = rule?.re.exec(u.pathname);
    // An item's path names it on any of the platform's hosts, such as music.youtube.com.
    const item = post || ITEM_PATH[platform]?.test(u.pathname);
    const host = alias || item ? CANONICAL_HOST[platform] : undefined;
    if (host) {
      u.protocol = 'https:';
      u.hostname = host;
      const kept = (item ? ITEM_PARAMS : KEPT_PARAMS)[platform] ?? [];
      for (const k of [...u.searchParams.keys()]) if (!kept.includes(k)) u.searchParams.delete(k);
      if (rule && post) u.pathname = rule.path(post[1]!);
    } else {
      for (const k of [...u.searchParams.keys()]) if (/^(utm_|si$|igsh|ref_src$|fbclid$)/.test(k)) u.searchParams.delete(k);
    }
    return u;
  } catch {
    return null;
  }
}

/** Canonical form for dedupe: one host per platform, no fragment, no tracking params, no trailing slash. */
export function normalizeUrl(url: string): string | null {
  return canonicalUrl(url)?.href.replace(/\/$/, '') ?? null;
}

/** Extracts links from content and Discord embeds. unfurledOnly excludes bot-written links without Discord previews. */
export function extractLinks(content: string, embeds: unknown, unfurledOnly = false): ExtractedLink[] {
  const previews = Array.isArray(embeds) ? embeds as RawEmbed[] : [];
  if ((!content || unfurledOnly) && !previews.length) return [];
  const byUrl = new Map<string, ExtractedLink>();
  const add = (raw: string, e?: RawEmbed): void => {
    const canonical = canonicalUrl(raw);
    if (!canonical || IGNORED_HOSTS.test(canonical.hostname)) return;
    const url = canonical.href.replace(/\/$/, '');
    const prev = byUrl.get(url);
    byUrl.set(url, {
      url,
      platform: classifyHost(canonical.hostname),
      title: e?.title ?? prev?.title ?? null,
      description: e?.description ?? prev?.description ?? null,
      // Discord's media-proxy copy only: the app never fetches third-party hosts directly.
      thumbnailUrl: e?.thumbnail?.proxy_url ?? e?.image?.proxy_url ?? prev?.thumbnailUrl ?? null,
      site: e?.provider?.name ?? prev?.site ?? null,
    });
  };
  if (!unfurledOnly && content) for (const m of linkify.find(content, 'url')) add(m.href);
  for (const e of previews) if (e.url) add(e.url, e);
  return [...byUrl.values()];
}
