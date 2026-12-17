import { describe, expect, it } from 'vitest';
import { normalizeAiSettings } from '@shared/aiSettings';
import { providerDeclarations } from '@shared/aiProviders';
import { definePlugin } from '@plugin-sdk/shared';
import type { LlmProvider, ProviderImpl, WebRequest } from '@plugin-sdk/core';
import { ProviderRegistry } from '../src/core/ai/registry';
import { revocable } from '../src/core/ai/revocable';
import { scopedProvider } from '../src/core/ai/readScope';
import { WEB_QUERY_MAX_CHARS, WEB_URL_MAX_CHARS, isPublicAddress, webAction } from '../src/core/ai/web';

const plugin = definePlugin({ manifest: { id: 'probe', name: 'Probe', version: '1', description: '' }, providers: [
  { id: 'probe', label: 'Probe', displayName: 'Probe', web: { search: true, fetch: true } },
  { id: 'probe.search', label: 'Search only', displayName: 'Search only', web: { search: true } },
  { id: 'probe.none', label: 'No web', displayName: 'No web' },
] });
const declared = providerDeclarations([plugin]);
const settings = normalizeAiSettings({ providers: { probe: { enabled: true }, 'probe.search': { enabled: true }, 'probe.none': { enabled: true } } }, declared);
/** Names resolve as the map says; unknown names fail like DNS. */
const hosts: Record<string, string[]> = { 'example.com': ['93.184.215.14'], 'router.lan': ['192.168.1.1'], 'split.example': ['93.184.215.14', '10.0.0.2'] };
const lookup = async (host: string): Promise<string[]> => hosts[host] ?? Promise.reject(new Error(`getaddrinfo ENOTFOUND ${host}`));

function start(web: LlmProvider['web']) {
  const calls: WebRequest[] = [];
  const impl: ProviderImpl = {
    create: (_choice, account) => ({ id: account.id, maxInputChars: 1, complete: async () => ({ text: '' }), listModels: async () => [],
      ...(web ? { web: (req: WebRequest) => { calls.push(req); return web(req); } } : {}) }),
    status: async () => ({ available: true, detail: 'ok', models: [] }),
  };
  const registry = new ProviderRegistry(() => undefined, declared, lookup);
  registry.bindAccounts(() => settings, () => undefined);
  for (const id of ['probe', 'probe.search', 'probe.none']) registry.register(id, impl);
  // The proxy client key is redacted from every provider's errors.
  registry.setProxyKey('secret-key-123');
  return { calls, get: (id: string) => registry.get(id, settings) };
}

const answer = async () => ({ text: 'Found it.', sources: [{ url: 'https://a.example/', title: 'A' }] });

describe('provider web contract', () => {
  it('checks actions: trimmed bounded queries, http(s) URLs without credentials', () => {
    expect(webAction({ kind: 'search', query: '  solid signals ' })).toEqual({ kind: 'search', query: 'solid signals' });
    expect(webAction({ kind: 'fetch', url: 'https://Example.com/a b' })).toEqual({ kind: 'fetch', url: 'https://example.com/a%20b' });
    for (const bad of [
      { kind: 'search', query: ' ' }, { kind: 'search', query: 'x'.repeat(WEB_QUERY_MAX_CHARS + 1) },
      { kind: 'fetch', url: 'file:///etc/passwd' }, { kind: 'fetch', url: 'not a url' }, { kind: 'fetch', url: 'https://u:p@example.com/' },
      { kind: 'fetch', url: `https://example.com/${'x'.repeat(WEB_URL_MAX_CHARS)}` },
      // Within the cap as typed, over it once percent-encoded: the encoded form is what is sent.
      { kind: 'fetch', url: `https://example.com/${'字'.repeat(WEB_URL_MAX_CHARS / 4)}` }, { kind: 'browse', url: 'https://example.com/' }, null,
    ]) expect(() => webAction(bad), JSON.stringify(bad)).toThrow(TypeError);
  });

  it('classes loopback, private, link-local, CGNAT and mapped addresses as non-public', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'localhost'])
      expect(isPublicAddress(a), a).toBe(false);
    for (const a of ['93.184.215.14', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(a), a).toBe(true);
  });

  it('offers web only for declared kinds, and passes the provider only the checked action', async () => {
    const h = start(answer);
    expect(h.get('probe.none').web).toBeUndefined();
    await expect(h.get('probe.search').web!({ action: { kind: 'fetch', url: 'https://example.com/' } })).rejects.toThrow("Search only doesn't offer web fetch.");
    await expect(h.get('probe').web!({ action: { kind: 'search', query: ' q ' }, model: 'm' })).resolves.toEqual(await answer());
    expect(h.calls.map((c) => [c.action, c.model])).toEqual([[{ kind: 'search', query: 'q' }, 'm']]);
  });

  it('refuses a fetch whose host is, or resolves to, this computer or a private network, before the provider runs', async () => {
    const h = start(answer);
    const fetch = (url: string) => h.get('probe').web!({ action: { kind: 'fetch', url } });
    for (const url of ['http://127.0.0.1:9337/json', 'http://[::1]/', 'http://router.lan/', 'https://split.example/'])
      await expect(fetch(url), url).rejects.toThrow('only public web pages can be read');
    await expect(fetch('https://nowhere.invalid/')).rejects.toThrow('ENOTFOUND');
    expect(h.calls).toEqual([]);
    await expect(fetch('https://example.com/page')).resolves.toMatchObject({ text: 'Found it.' });
  });

  it('keeps only well-formed, distinct provider sources and redacts a key an error echoes', async () => {
    const h = start(async () => ({ text: 't', sources: [{ url: 'https://a/', title: '' }, { url: 'https://a/', title: 'dup' }, { title: 'no url' }, { url: 'no URL' }, { url: ' ' }, { url: 'javascript:alert(1)' }, 7] as never }));
    await expect(h.get('probe').web!({ action: { kind: 'search', query: 'q' } })).resolves.toEqual({ text: 't', sources: [{ url: 'https://a/', title: null }] });
    const failing = start(async () => { throw new Error('bad key secret-key-123'); });
    await expect(failing.get('probe').web!({ action: { kind: 'search', query: 'q' } })).rejects.toThrow('bad key [API key]');
  });

  it('settles a pending web call when its holder is revoked, and plugins reach it without declaring reads', async () => {
    const h = start(() => new Promise(() => undefined));
    const lifetime = new AbortController();
    const provider = scopedProvider(revocable(h.get('probe'), lifetime.signal), () => { throw new Error('web declares no reads'); });
    const pending = provider.web!({ action: { kind: 'search', query: 'q' } });
    lifetime.abort(new Error('plugin turned off'));
    await expect(pending).rejects.toThrow('plugin turned off');
  });
});
