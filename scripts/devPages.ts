// The desktop keeps Vite HMR. External pages refresh on navigation and share a watched, in-memory build.
import { realpathSync } from 'node:fs';
import { Worker, type MessagePort } from 'node:worker_threads';
import { delimiter, extname, join, resolve } from 'node:path';
import { build, type InlineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { bundledPlugins, pageInputs, pagesPlugin, pluginDirs, type PluginSource } from '../bundledPlugins';
import { HASHED_BUILD_ASSET, IMMUTABLE_ASSET, MIME, REVALIDATE_ASSET } from '../src/main/plugins/assetCache';
import { withPageRecovery } from '../src/shared/installedBrowser';

// While the desktop starts, paint the standard recovery control immediately. Only the script waits for the build.
const READY_SCRIPT = '/assets/dev-pages-ready.js';
const STARTING = withPageRecovery(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
  <script type="module" src="${READY_SCRIPT}"></script></head><body><div id="root"></div></body></html>`);

interface PageBuild {
  root: string;
  source: PluginSource;
  resolve?: InlineConfig['resolve'];
  define?: InlineConfig['define'];
}

type Snapshot = Map<string, Uint8Array>;

/** How built pages are written: code minified, stylesheets only without comments. A CSS minifier rewrites the theme
 *  tokens scripts read as text (theme/panelColors.ts) and drops the -webkit- declarations iPhones need. */
export const pageOutput = {
  css: { postcss: { plugins: [{ postcssPlugin: 'chattypop-drop-comments', Comment: (comment) => { comment.remove(); } }] } },
  build: { minify: 'oxc', cssMinify: false },
} satisfies InlineConfig;

export function browserPlugins(root: string, source: PluginSource) {
  return [solid(), bundledPlugins(join(root, '../..'), 'browser', source), pagesPlugin(root, source)];
}

/** Run transforms off the desktop server's request thread. The watcher never writes into the packaged renderer. */
export async function watchPages({ root: directory, source: plugins, resolve, define }: PageBuild, port: MessagePort): Promise<void> {
  // Virtual entries and watched modules must use the real paths reported by Vite and the filesystem.
  const root = realpathSync.native(directory);
  const dirs = pluginDirs(plugins.dirs).map((dir) => realpathSync.native(dir));
  const source = { ...plugins, dirs: dirs.join(delimiter) };
  let files: Snapshot;
  const publish: Plugin = {
    name: 'chattypop-page-snapshot',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        files = new Map();
        for (const [name, file] of Object.entries(bundle)) {
          if (name.endsWith('.html') || name.startsWith('assets/')) {
            files.set('/' + name, Buffer.from(file.type === 'chunk' ? file.code : file.source));
          }
        }
      },
    },
  };
  const watcher = await build({
    root, resolve, define, configFile: false, logLevel: 'warn',
    css: pageOutput.css,
    plugins: [...browserPlugins(root, source), publish],
    build: {
      ...pageOutput.build,
      write: false,
      watch: { skipWrite: true },
      reportCompressedSize: false,
      modulePreload: { polyfill: false },
      rolldownOptions: { input: pageInputs(root, source) },
    },
  });
  if (!('on' in watcher)) throw new Error('Expected a watched page build.');
  watcher.on('event', (event) => {
    if (event.code === 'BUNDLE_END') port.postMessage(files);
    if (event.code === 'ERROR') port.postMessage(null);
  });
  port.once('message', () => void watcher.close());
}

export function devPages(options: PageBuild): Plugin {
  return {
    name: 'chattypop-dev-pages',
    enforce: 'pre',
    configureServer(server) {
      const pages = new Set(Object.keys(pageInputs(options.root, options.source)).map((id) => '/' + id + '.html'));
      const ready = Promise.withResolvers<void>();
      let starting = true;
      let current: Snapshot = new Map();
      let previous: Snapshot = new Map();
      const worker = new Worker(resolve('scripts/devPagesWorker.mjs'), { workerData: options });
      const publish = (files: Snapshot | null) => {
        // A navigation overlapping a rebuild can still finish loading the preceding page.
        if (files) {
          previous = current;
          current = files;
        }
        // Fall through to the source page if the initial build failed.
        starting = false;
        ready.resolve();
      };
      worker.on('message', publish);
      worker.once('exit', () => publish(null));
      worker.on('error', (error) => server.config.logger.error(String(error)));
      server.httpServer?.once('close', () => worker.postMessage('close'));
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url ?? '/').split('?')[0]!;
        if (path === READY_SCRIPT || (starting && pages.has(path))) {
          const script = path === READY_SCRIPT;
          if (script) await ready.promise;
          res.setHeader('cache-control', 'no-store');
          res.setHeader('content-type', MIME[script ? '.js' : '.html']!);
          res.end(script ? 'location.reload();' : STARTING);
          return;
        }
        const body = current.get(path) ?? previous.get(path);
        if (!body) return next();
        res.setHeader('content-type', MIME[extname(path)] ?? 'application/octet-stream');
        res.setHeader('cache-control', HASHED_BUILD_ASSET.test(path) ? IMMUTABLE_ASSET : REVALIDATE_ASSET);
        res.setHeader('content-length', body.length);
        res.end(body);
      });
    },
  };
}
