// Selected plugin pages build as <id>.html; relative scripts resolve within the plugin and public files copy to the output. Excluded plugins ship no page.
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { devPages } from '../scripts/devPages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSTALLED_PAGE_BOOTSTRAP, PAGE_BOOTSTRAP, pageInputs, pagesPlugin } from '../bundledPlugins';
import { INSTALLED_PAGE_SHELL } from '@shared/installedBrowser';
import { SETTINGS_KEYS } from '@shared/settings';
import { MAIN_INVOKE } from '@shared/contract';
import { rendererPages, staticFile } from '../src/main/plugins/pages';
import { tempDir } from './helpers';

const HTML = '<!doctype html><html><body><script type="module" src="./main.tsx"></script></body></html>';

/** A plugin repo clone's plugins folder, as the dev loop names it: `probe` with a page, `other` without. */
function project(): { plugins: string; rendererRoot: string; page: string } {
  const root = tempDir();
  const plugins = join(root, 'plugins');
  const page = join(plugins, 'probe/page');
  mkdirSync(join(page, 'public/install'), { recursive: true });
  mkdirSync(join(plugins, 'other/renderer'), { recursive: true });
  writeFileSync(join(page, 'index.html'), HTML);
  writeFileSync(join(page, 'public/sw.js'), 'self');
  writeFileSync(join(page, 'public/install/icon.png'), 'png');
  return { plugins, rendererRoot: join(root, 'src/renderer'), page };
}

type Hook = (...args: unknown[]) => unknown;
const hook = (plugin: object, name: string): Hook => (plugin as Record<string, Hook>)[name]!;

describe('plugin pages', () => {
  const shell = (rendererRoot: string) => ({ 'installed-page': join(rendererRoot, INSTALLED_PAGE_SHELL) });

  it('adds a build input per selected plugin page, named at the renderer root, and always the installed-page shell', () => {
    const { plugins, rendererRoot } = project();
    expect(pageInputs(rendererRoot, { dirs: plugins })).toEqual({ probe: join(rendererRoot, 'probe.html'), ...shell(rendererRoot) });
    expect(pageInputs(rendererRoot, { dirs: plugins, selection: 'other' })).toEqual(shell(rendererRoot));
  });

  it('builds the installed-page shell: a head holding only the installed pages’ bootstrap', () => {
    const { plugins, rendererRoot } = project();
    const plugin = pagesPlugin(rendererRoot, { dirs: plugins });
    const html = shell(rendererRoot)['installed-page'];
    expect(hook(plugin, 'resolveId')(html, undefined)).toBe(html);
    expect(/<head>\s*<script type="module" src="([^"]+)"><\/script>\s*<\/head>/.exec(hook(plugin, 'load')(html) as string)?.[1]).toBe(INSTALLED_PAGE_BOOTSTRAP);
    expect(existsSync(join(resolve(import.meta.dirname, '../src/renderer'), INSTALLED_PAGE_BOOTSTRAP))).toBe(true);
  });

  it.each(['installed-page', 'index', 'skeleton'])('refuses a plugin page that would replace the host page %s.html', (id) => {
    const { plugins, rendererRoot } = project();
    mkdirSync(join(plugins, `${id}/page`), { recursive: true });
    writeFileSync(join(plugins, `${id}/page/index.html`), HTML);
    expect(() => pageInputs(rendererRoot, { dirs: plugins })).toThrow(new RegExp(`would replace the host's ${id}\.html`));
  });

  it('loads the page from its plugin folder, after the host bootstrap, and resolves its relative scripts there', () => {
    const { plugins, rendererRoot, page } = project();
    const plugin = pagesPlugin(rendererRoot, { dirs: plugins });
    const html = pageInputs(rendererRoot, { dirs: plugins })['probe']!;
    expect(hook(plugin, 'resolveId')(html, undefined)).toBe(html);
    const addWatchFile = vi.fn();
    expect(hook(plugin, 'load').call({ addWatchFile }, html)).toBe(
      HTML.replace('<script type="module"', `<script type="module" src="${PAGE_BOOTSTRAP}"></script>
    <script type="module"`),
    );
    expect(addWatchFile).toHaveBeenCalledWith(join(page, 'index.html'));
    expect(existsSync(join(resolve(import.meta.dirname, '../src/renderer'), PAGE_BOOTSTRAP))).toBe(true);
    expect(hook(plugin, 'resolveId')('./main.tsx', html)).toBe(join(page, 'main.tsx'));
    expect(hook(plugin, 'resolveId')('./main.tsx', join(rendererRoot, 'index.html'))).toBeUndefined();
    expect(hook(plugin, 'load')(join(rendererRoot, 'index.html'))).toBeUndefined();
  });

  it('provides a script-independent reload link before a bundled page mounts', () => {
    const { plugins, rendererRoot, page } = project();
    writeFileSync(join(page, 'index.html'), HTML.replace('<body>', '<body><div id="root"></div>'));
    const file = pageInputs(rendererRoot, { dirs: plugins })['probe']!;
    const html = hook(pagesPlugin(rendererRoot, { dirs: plugins }), 'load').call({ addWatchFile: vi.fn() }, file);
    expect(html).toContain('<a href="">Reload</a></div><div id="root"></div>');
  });

  it('copies the page’s public files to the output root, and none for a plugin left out', () => {
    const { plugins, rendererRoot } = project();
    const emitted = (selection?: string): string[] => {
      const files: string[] = [];
      hook(pagesPlugin(rendererRoot, { dirs: plugins, selection }), 'generateBundle').call({ emitFile: (f: { fileName: string }) => files.push(f.fileName) });
      return files.sort();
    };
    expect(emitted()).toEqual(['install/icon.png', 'sw.js']);
    expect(emitted('none')).toEqual([]);
  });

  it('bundles external pages, watches edits and leaves window HMR on the dev server', async () => {
    const { plugins, rendererRoot: root, page } = project();
    const pluginAlias = join(plugins, '..', 'plugins-link');
    symlinkSync(plugins, pluginAlias, 'junction');
    const source = { dirs: pluginAlias };
    mkdirSync(join(root, 'src/plugins'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<html><head></head></html>');
    writeFileSync(join(root, PAGE_BOOTSTRAP), 'window.ready = true;');
    writeFileSync(join(root, INSTALLED_PAGE_BOOTSTRAP), 'window.installed = true;');
    writeFileSync(join(page, 'main.tsx'), 'window.testPage = true;');
    const alias = join(plugins, '..', 'renderer-link');
    symlinkSync(root, alias, 'junction');
    const bundle = devPages({ root: alias, source });
    const server = await createServer({
      root, configFile: false, logLevel: 'silent', plugins: [bundle, pagesPlugin(root, source)],
      server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { noDiscovery: true },
    });
    try {
      await server.listen();
      const get = (path: string) => fetch(new URL(path, server.resolvedUrls!.local[0]!));
      expect(await (await get('/index.html')).text()).toContain('/@vite/client');
      const read = async () => (await get('/probe.html')).text();
      const starting = await read();
      if (starting.includes('dev-pages-ready.js')) {
        expect(starting).toContain('Reload');
        const ready = await get(/src="([^"]+)"/.exec(starting)![1]!);
        expect(ready.headers.get('cache-control')).toBe('no-store');
        expect(await ready.text()).toContain('location.reload()');
      }
      const html = await read();
      expect(html).not.toContain('/@vite/client');
      expect(await (await get('/' + INSTALLED_PAGE_SHELL)).text()).toContain('/assets/');
      const entry = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!;
      const script = await get(entry);
      expect(script.headers.get('cache-control')).toContain('immutable');
      expect(await script.text()).toContain('testPage');
      writeFileSync(join(page, 'main.tsx'), 'window.changedPage = true;');
      const updated = await vi.waitFor(async () => {
        const next = await read();
        expect(next).toContain('/assets/');
        expect(next).not.toContain(entry);
        return /src="(\/assets\/[^"]+\.js)"/.exec(next)![1]!;
      });
      expect(await (await get(updated)).text()).toContain('changedPage');
      expect(await (await get(entry)).text()).toContain('testPage');
    } finally {
      await server.close();
    }
  });

  it('serves development pages with the host bootstrap before the plugin entry', async () => {
    const { plugins, rendererRoot, page } = project();
    const plugin = pagesPlugin(rendererRoot, { dirs: plugins });
    let serve: Hook = () => undefined;
    hook(plugin, 'configureServer')({
      middlewares: { use: (handler: Hook) => { serve = handler; } },
      transformIndexHtml: async (_path: string, html: string) => html,
    });
    const html = await new Promise<string>((resolve, reject) => {
      const response = { setHeader: () => response, end: resolve };
      serve({ url: '/probe.html' }, response, reject);
    });
    const scripts = [...html.matchAll(/<script type="module" src="([^"]+)"/g)].map((match) => match[1]);
    expect(scripts).toEqual([PAGE_BOOTSTRAP, `/@fs/${join(page, 'main.tsx').replaceAll('\\', '/')}`]);
  });
});

describe('a transport page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reaches only the server that served it, and installs the phone API over its transport and the media root', async () => {
    const fetched: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string) => void fetched.push(url));
    vi.stubGlobal('window', {});
    // Renderer modules (DOM types): imported by path so the node type-check doesn't follow them.
    const transportPath = '@plugin-sdk/renderer/shell/transport';
    const phoneApiPath = '@plugin-sdk/renderer/shell/phoneApi';
    const { installRendererApi, pageFetch } = (await import(transportPath)) as {
      installRendererApi: (api: unknown, mediaRoot: string) => void;
      pageFetch: (path: string) => Promise<unknown>;
    };
    const { createPhoneRendererApi } = (await import(phoneApiPath)) as {
      createPhoneRendererApi: (t: { call(c: { group: string; method: string; params: unknown[] }): Promise<unknown>; listen(deliver: unknown): void; openExport?(page: Promise<unknown>, format: string): void; openPage?(page: unknown, format: string): void }) => unknown;
    };
    const { mediaUrl } = await import('@shared/media');
    await pageFetch('/rpc');
    expect(fetched).toEqual(['/rpc']);
    for (const url of ['https://elsewhere.example/', '//elsewhere.example/x', 'rpc']) expect(() => pageFetch(url)).toThrow(/Not a path/);
    const call = vi.fn(async () => 'up');
    const openExport = vi.fn();
    installRendererApi(createPhoneRendererApi({ call, listen: () => undefined, openExport }), '/media/');
    const leaf = '@/api';
    const { api } = (await import(leaf)) as {
      api: { core: { status(): Promise<string>; setSetting(key: string, value: unknown): Promise<void> }; desktop: { state(): Promise<unknown> }; storage: { move(): Promise<void> }; plugins: { callCore(id: string, name: string, args: unknown[]): Promise<unknown> } };
    };
    await expect(api.core.status()).resolves.toBe('up');
    expect(call).toHaveBeenCalledExactlyOnceWith({ group: 'core', method: 'status', params: [] });
    // A setting the phone may write travels; any other stays this visit's own choice, never sent.
    await api.core.setSetting(SETTINGS_KEYS.archiveDensity, 'cozy');
    expect(call).toHaveBeenCalledOnce();
    await api.core.setSetting(SETTINGS_KEYS.countedBots, ['b1']);
    expect(call).toHaveBeenLastCalledWith({ group: 'core', method: 'setSetting', params: [SETTINGS_KEYS.countedBots, ['b1']] });
    // Main's Settings calls travel by channel; one needing the PC's screen is refused here.
    await api.desktop.state();
    expect(call).toHaveBeenLastCalledWith({ group: 'main', method: MAIN_INVOKE.desktop.state, params: [] });
    await expect(api.storage.move()).rejects.toThrow(/only on the desktop/);
    // A plugin member for desktop windows only is refused on the phone, never sent.
    await expect(api.plugins.callCore('plans', 'list', [1])).rejects.toThrow(/only on the desktop/);
    expect(call).toHaveBeenCalledTimes(3);
    expect(mediaUrl('avatar', '1')).toBe('/media/avatar/1');
    // An HTML export opens through the transport, in the phone's browser, not as a download.
    const exportPath = '@/ui/exportPage';
    const { exportHtmlPage, exportPdfPage } = (await import(exportPath)) as { exportHtmlPage: (page: unknown) => void; exportPdfPage: (page: unknown) => Promise<void> };
    const page = { html: '<p>x</p>', fileName: 'x.html' };
    // The transport gets the page while it is still being made, within the tap, so the browser may open its window.
    void exportHtmlPage(Promise.resolve(page));
    expect(openExport).toHaveBeenCalledExactlyOnceWith(expect.any(Promise), 'html');
    await expect(openExport.mock.calls[0]![0]).resolves.toEqual(page);
    // A PDF the desktop draws opens the same way, never through a desktop-only save.
    const pdf = { html: '<p>x</p>', fileName: 'x.pdf', width: 800 };
    await exportPdfPage(pdf);
    expect(openExport).toHaveBeenLastCalledWith(expect.any(Promise), 'pdf');
    await expect(openExport.mock.calls[1]![0]).resolves.toEqual(pdf);
    expect(call).toHaveBeenCalledTimes(3);
  });
  it("hands an older transport's openPage the export once it is made", async () => {
    vi.stubGlobal('window', {});
    const phoneApiPath = '@plugin-sdk/renderer/shell/phoneApi';
    const { createPhoneRendererApi } = (await import(phoneApiPath)) as {
      createPhoneRendererApi: (t: { call(): Promise<unknown>; listen(): void; openPage(page: unknown, format: string): void }) => { openExport?(page: Promise<unknown>, format: string): void };
    };
    const openPage = vi.fn();
    const api = createPhoneRendererApi({ call: async () => undefined, listen: () => undefined, openPage });
    const page = { html: '<p>x</p>', fileName: 'x.html' };
    api.openExport!(Promise.resolve(page), 'html');
    await vi.waitFor(() => expect(openPage).toHaveBeenCalledExactlyOnceWith(page, 'html'));
  });
});

describe('the renderer’s pages as replies (main ctx.pages)', () => {
  it('serves a built file with its type and length, and 404 for one missing or outside the build', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'probe.html'), 'page');
    const pages = rendererPages(dir, null);
    const page = await pages.response('/probe.html');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-length')).toBe('4');
    expect(await page.text()).toBe('page');
    for (const path of ['/missing.js', '/../x', '/%2e%2e/x', '/%E0%A4%A', '/']) expect((await pages.response(path)).status).toBe(404);
    expect(staticFile(dir, '/a%00b')).toBeNull();
  });

  it('forwards to the dev server in development, and answers 502 while it is down', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: URL) => {
      fetched.push(url.href);
      return new Response('dev');
    });
    expect(await (await rendererPages('', 'http://localhost:5173').response('/probe.html', '?v=1')).text()).toBe('dev');
    expect(fetched).toEqual(['http://localhost:5173/probe.html?v=1']);
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('down')));
    expect((await rendererPages('', 'http://localhost:5173').response('/probe.html')).status).toBe(502);
    vi.unstubAllGlobals();
  });

  it('keeps every dev request on the dev server’s origin, whatever the path, and follows no redirect', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
      fetched.push(url.href);
      if (init?.redirect !== 'error' && url.pathname === '/moved') return Response.redirect('http://127.0.0.1:9337/json', 302);
      if (url.pathname === '/moved') throw new TypeError('redirect');
      return new Response('dev');
    });
    const pages = rendererPages('', 'http://localhost:5173');
    for (const path of ['//127.0.0.1:9337/json', '/\\127.0.0.1:9337/json']) await pages.response(path);
    expect((await pages.response('http://127.0.0.1:9337/json')).status).toBe(404);
    expect(fetched.map((u) => new URL(u).origin)).toEqual(['http://localhost:5173', 'http://localhost:5173']);
    expect((await pages.response('/moved')).status).toBe(502);
    vi.unstubAllGlobals();
  });
});
