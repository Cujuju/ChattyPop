// One provider web search or page read (LlmProvider.web): the host checks the action and result; the caller owns permission.
import dns from 'node:dns';
import net from 'node:net';
import type { LlmProvider, WebAction, WebKind, WebRequest, WebResult, WebSource } from './types';

/** A query is a phrase; the cap bounds what one approved query can carry off the machine. */
export const WEB_QUERY_MAX_CHARS = 500;
/** Long enough for real page URLs with query strings; bounds what one approved URL can carry. */
export const WEB_URL_MAX_CHARS = 2048;

/** `text` as an http(s) URL; null otherwise. */
function webUrl(text: string): URL | null {
  const url = URL.canParse(text) ? new URL(text) : null;
  return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url : null;
}

/** The action as the provider receives it; throws TypeError naming what is wrong. Search queries are trimmed; URLs normalized. */
export function webAction(value: unknown): WebAction {
  const a = value as Partial<{ kind: unknown; query: unknown; url: unknown }> | null;
  if (a?.kind === 'search') {
    const query = typeof a.query === 'string' ? a.query.trim() : '';
    if (!query) throw new TypeError('A web search needs a query.');
    if (query.length > WEB_QUERY_MAX_CHARS) throw new TypeError(`A web search query is at most ${WEB_QUERY_MAX_CHARS} characters.`);
    return { kind: 'search', query };
  }
  if (a?.kind === 'fetch') {
    const url = webUrl(typeof a.url === 'string' ? a.url.trim() : '');
    if (!url) throw new TypeError('A web page URL must be an http or https address.');
    if (url.username || url.password) throw new TypeError('A web page URL may not carry a user name or password.');
    // The normalized form is what is approved and sent, so the cap applies to it (percent-encoding can lengthen it).
    if (url.href.length > WEB_URL_MAX_CHARS) throw new TypeError(`A web page URL is at most ${WEB_URL_MAX_CHARS} characters.`);
    return { kind: 'fetch', url: url.href };
  }
  throw new TypeError("A web action's kind is search or fetch.");
}

// IANA special-purpose ranges (RFC 6890 and successors): loopback, private, link-local, CGNAT, documentation, multicast, reserved.
const NON_PUBLIC = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) NON_PUBLIC.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) NON_PUBLIC.addSubnet(address, prefix, 'ipv6');
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** Whether `address` (an IP literal) is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const mapped = IPV4_MAPPED.exec(address);
  if (mapped) return !NON_PUBLIC.check(mapped[1]!, 'ipv4');
  const family = net.isIP(address);
  if (family === 0) return false;
  return !NON_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Resolves a host name to its addresses; injectable for tests. */
export type HostLookup = (host: string) => Promise<string[]>;
const systemLookup: HostLookup = async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address);

/** Throws unless every address `url`'s host resolves to is public: a provider's fetch may run on this PC (Claude Code's WebFetch). */
export async function assertPublicHost(url: URL, lookup: HostLookup = systemLookup): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [host] : await lookup(host);
  if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
    throw new Error(`${url.hostname} is on this computer or a private network; only public web pages can be read.`);
  }
}

/** Provider-reported pages; malformed entries are dropped and duplicates folded, never guessed. */
function sources(value: unknown): WebSource[] {
  const found = new Map<string, WebSource>();
  for (const entry of Array.isArray(value) ? value : []) {
    const s = entry as Partial<WebSource> | null;
    const url = typeof s?.url === 'string' ? webUrl(s.url.trim())?.href : undefined;
    if (!url || found.has(url)) continue;
    found.set(url, { url, title: typeof s!.title === 'string' && s!.title ? s!.title : null });
  }
  return [...found.values()];
}

/** `provider.web` limited to the declared kinds: actions checked, fetches public-only, results shaped. Absent when it declares none. */
export function webContract(provider: LlmProvider, offered: Partial<Record<WebKind, boolean>> | undefined, label: string,
  lookup?: HostLookup): LlmProvider['web'] {
  const web = provider.web;
  if (!offered?.search && !offered?.fetch) return undefined;
  return async (req: WebRequest): Promise<WebResult> => {
    const action = webAction(req.action);
    if (!offered[action.kind] || !web) throw new Error(`${label} doesn't offer web ${action.kind}.`);
    if (action.kind === 'fetch') await assertPublicHost(new URL(action.url), lookup);
    req.signal?.throwIfAborted();
    const result = await web.call(provider, { ...req, action });
    if (typeof result?.text !== 'string') throw new Error(`${label} returned no web ${action.kind} answer.`);
    return { ...result, text: result.text, sources: sources(result.sources) };
  };
}
