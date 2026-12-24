import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { RendererConfigFactory } from 'electron-vite';
import { build, type Rollup } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import config from '../electron.vite.config';
import { userSelectViolations } from '../scripts/pluginScan/rules';
import { PLUGINS_DIR } from './rendererGraph';

// Requires Safari’s -webkit-user-select prefix; plugin scanning applies the same rule.
/** Host styles and fixture plugin folders; the app holds no plugins. */
const HOST_STYLES = resolve(__dirname, '../src/renderer/src');
const CSS_DIRS = [HOST_STYLES, PLUGINS_DIR];

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : []));

describe('Safari prefixes', () => {
  it('every user-select has a -webkit-user-select of the same value beside it', () => {
    const files = CSS_DIRS.flatMap(cssFiles);
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap((file) => userSelectViolations({ rel: file, text: readFileSync(file, 'utf8') }))).toEqual([]);
  });

  it('names a user-select without its prefix, or with another value, by line', () => {
    const text = '.a {\n  color: red;\n  user-select: none;\n}\n.b { user-select: text; -webkit-user-select: none; }\n.c { user-select: all; -webkit-user-select: all; }\n';
    expect(userSelectViolations({ rel: 'x.css', text })).toEqual([
      'x.css:3: user-select: none needs -webkit-user-select: none beside it',
      'x.css:5: user-select: text needs -webkit-user-select: text beside it',
    ]);
  });
});

/** What a CSS minifier drops or rewrites: vendor-prefixed declarations, and the theme tokens scripts read as text. */
const FRAGILE_DECLARATION = /(?<![\w-])(?:-(?:webkit|moz)|--cp)-[\w-]+\s*:[^;{}]+/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;
const IMPORTED_SHEET = /@import '(\.[^']+)'/g;
const fragile = (css: string): string[] => [...css.replace(COMMENT, '').matchAll(FRAGILE_DECLARATION)].map(([text]) => text.replace(/\s+/g, ' ').replace(/ ?([:,()]) ?/g, '$1').trim());

describe('packaged pages', () => {
  const ENTRY = 'virtual:every-host-style';
  const SCRIPT = `/** Why this exists. */
export function describePerson(personName) { return 'Hello ' + personName; }`;
  const sheets = new Map(cssFiles(HOST_STYLES).map((file) => [file, readFileSync(file, 'utf8')]));
  let output: Rollup.RolldownOutput['output'];
  const written = (extension: string): string =>
    output.filter((file) => file.fileName.endsWith(extension)).map((file) => (file.type === 'chunk' ? file.code : String(file.source))).join('\n');

  // The renderer build as `electron-vite build` resolves it, its pages replaced by one that loads each host stylesheet once.
  beforeAll(async () => {
    const imported = new Set([...sheets].flatMap(([file, css]) => [...css.matchAll(IMPORTED_SHEET)].map((m) => resolve(dirname(file), m[1]!))));
    const loaded = [...sheets.keys()].filter((file) => !imported.has(file));
    const page = await new RendererConfigFactory(config({ command: 'build', mode: 'production' }).renderer!, { configFile: false, logLevel: 'silent' }, {}).build();
    page.build = { ...page.build, write: false, rolldownOptions: { input: ENTRY, preserveEntrySignatures: 'strict' } };
    page.plugins = [...page.plugins!, {
      name: 'every-host-style',
      resolveId: (id) => (id === ENTRY ? id : undefined),
      // Exported, because the build leaves out a CSS module nothing uses.
      load: (id) => (id === ENTRY ? [...loaded.map((file, i) => `export * as sheet${i} from ${JSON.stringify(file)};`), SCRIPT].join('\n') : undefined),
    }];
    ({ output } = (await build(page)) as Rollup.RolldownOutput);
  });

  it('keep every prefixed declaration and theme token as written', () => {
    const css = written('.css');
    const built = fragile(css);
    const missing = [...sheets.values()].flatMap(fragile).filter((declaration) => {
      const at = built.indexOf(declaration);
      if (at !== -1) built.splice(at, 1);
      return at === -1;
    });
    expect(missing).toEqual([]);
    expect(userSelectViolations({ rel: 'built.css', text: css })).toEqual([]);
  });

  it('carry shortened code, and the theme without its comments', () => {
    const css = written('.css');
    const comments = [...sheets].flatMap(([file, source]) => (dirname(file).startsWith(join(HOST_STYLES, 'theme')) ? source.match(COMMENT) ?? [] : []));
    expect(comments).not.toEqual([]);
    expect(comments.filter((comment) => css.includes(comment))).toEqual([]);
    expect(written('.js')).toContain('Hello ');
    expect(written('.js')).not.toMatch(/Why this exists|personName/);
  });
});
