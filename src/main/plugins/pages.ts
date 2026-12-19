// Serves renderer build files or Vite dev responses for external plugin pages, plus installed plugin pages/public assets.
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { INSTALLED_PAGE_ENTRY_META, INSTALLED_PAGE_SHELL, INSTALLED_PHONE_PATH, PAGE_RELOAD, withPageRecovery } from '@shared/installedBrowser';
import type { InstalledFiles, InstalledPageReply } from './installedFiles';
import { assetReply, HASHED_BUILD_ASSET, IMMUTABLE_ASSET, REVALIDATE_ASSET } from './assetCache';

const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;

/** MIME types of what the renderer build emits. */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

/** A file of the renderer build, or of its dev server, as a reply. */
export interface Pages {
  /** The file at `path` (`search` reaches the dev server only); 404 when missing or outside the build, 502 when the dev server is down. */
  response(path: string, search?: string): Promise<Response>;
}

/** Resolves URL files within root. Malformed or escaping paths return null. */
export function staticFile(root: string, urlPath: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (path.includes('\0')) return null;
  const file = normalize(join(root, path));
  return file.startsWith(root.endsWith(sep) ? root : root + sep) ? file : null;
}

/** Sets path/search on the dev-server origin without URL resolution, preventing //host escapes. Invalid paths return null. */
function devTarget(devUrl: string, path: string, search: string): URL | null {
  if (!path.startsWith('/')) return null;
  const url = new URL(devUrl);
  url.pathname = path;
  url.search = search;
  return url;
}

/** The page shell's head: the tags of the host's page bootstrap, as built (or served by the dev server). */
const SHELL_HEAD = /<head>([\s\S]*?)<\/head>/;
/** Where an installed page's HTML takes the host's tags: the end of its head, after its own metas (its CSP first). */
const HEAD_END = /<\/head>/i;

/** The shell's head from the build at `dir` or the dev server; null when it can't be read. */
async function shellHead(dir: string, devUrl: string | null): Promise<string | null> {
  const target = devUrl ? devTarget(devUrl, `/${INSTALLED_PAGE_SHELL}`, '') : null;
  const html = target
    ? await fetch(target, { redirect: 'error' }).then((r) => (r.ok ? r.text() : null), () => null)
    : await readFile(join(dir, INSTALLED_PAGE_SHELL), 'utf8').catch(() => null);
  return (html && SHELL_HEAD.exec(html)?.[1]?.trim()) || null;
}

/**
 * An installed page as served: its HTML with the shell's head, stylesheets and the entry meta, imported by the
 * bootstrap once host modules publish. Paths are manifest-checked: no quoting.
 */
function installedPage({ id, html, page }: InstalledPageReply, head: string): string | null {
  if (!HEAD_END.test(html)) return null;
  const url = (file: string): string => `${INSTALLED_PHONE_PATH}${id}/${file}`;
  const entry = url(page.entry);
  const tags = [
    head,
    `<link rel="modulepreload" href="${entry}">`,
    ...page.styles.map((s) => `<link rel="stylesheet" href="${url(s)}">`),
    `<meta name="${INSTALLED_PAGE_ENTRY_META}" content="${entry}">`,
  ];
  return withPageRecovery(html).replace(HEAD_END, (end) => `${tags.join('\n')}\n${end}`);
}

/** A failed document request can still commit in WKWebView, bypassing the shell's offline screen. */
function pageFailure(status: number): Response {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>ChattyPop</title><main>ChattyPop couldn’t load this page. Check that the desktop app is running. ${PAGE_RELOAD}</main></html>`;
  return new Response(html, { status, headers: { 'content-type': MIME['.html']!, 'cache-control': 'no-store' } });
}

const htmlReply = (html: string): Response => assetReply(html, MIME['.html']!);

/**
 * Pages for the renderer build at `dir`, or its dev server at `devUrl`, bound to this PC. `installed` serves
 * INSTALLED_PHONE_PATH and installed-page (`/<id>.html`) paths first, in development too.
 */
export function rendererPages(dir: string, devUrl: string | null, installed: InstalledFiles | null = null): Pages {
  return {
    async response(path, search = '') {
      if (path.startsWith(INSTALLED_PHONE_PATH)) {
        if (!installed) return new Response(null, { status: HTTP_NOT_FOUND });
        const rest = path.slice(INSTALLED_PHONE_PATH.length);
        const slash = rest.indexOf('/');
        return slash < 0 ? installed.response(rest, '') : installed.response(rest.slice(0, slash), rest.slice(slash));
      }
      const page = await installed?.page(path).catch((error: unknown) => {
        console.error('Failed to read the installed page', error);
        return pageFailure(HTTP_INTERNAL_ERROR);
      });
      if (page instanceof Response) return page.body ? page : pageFailure(page.status);
      if (page) {
        const head = await shellHead(dir, devUrl);
        if (!head) return pageFailure(devUrl ? HTTP_BAD_GATEWAY : HTTP_INTERNAL_ERROR);
        const html = installedPage(page, head);
        return html === null ? pageFailure(HTTP_INTERNAL_ERROR) : htmlReply(html);
      }
      const publicFile = await installed?.publicFile(path, search);
      if (publicFile) return publicFile;
      if (devUrl) {
        const target = devTarget(devUrl, path, search);
        if (!target) return new Response(null, { status: HTTP_NOT_FOUND });
        // Rejects dev-server redirects. External pages require manual reload instead of hot reload.
        return (await fetch(target, { redirect: 'error' }).catch(() => null)) ?? new Response(null, { status: HTTP_BAD_GATEWAY });
      }
      const file = staticFile(dir, path);
      const info = file ? await stat(file).catch(() => null) : null;
      if (!file || !info?.isFile()) return new Response(null, { status: HTTP_NOT_FOUND });
      const body = Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>;
      return new Response(body, { headers: {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': String(info.size),
        'cache-control': extname(file) !== '.html' && HASHED_BUILD_ASSET.test(path) ? IMMUTABLE_ASSET : REVALIDATE_ASSET,
        etag: `W/"${info.size}-${info.mtimeMs}"`, 'last-modified': info.mtime.toUTCString(),
      } });
    },
  };
}
