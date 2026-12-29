// The brochure's content (website/): its themes match the app's, and every screenshot and link has its target.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLUGIN_API_VERSION } from '@shared/plugins';
import { BUILT_IN_THEME_IDS, THEME_LABELS } from '@shared/settings';
import { ARRIVAL } from '../src/core/arrival';
import { PluginHost } from '../src/core/plugins/host';
import { tempDb, tempDir } from './helpers';

const ROOT = resolve(import.meta.dirname, '..');
const THEME_DIR = resolve(ROOT, 'src/renderer/src/theme');

interface Theme { id: string; name: string; scheme: string; colors: Record<string, string> }
interface Feature { id: string; shot?: string }
interface Section { id: string; lead?: Feature; features: Feature[] }

/** The site is plain JavaScript outside every tsconfig, so its modules load by path. */
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(resolve(ROOT, 'website', file)).href)) as T;
const { THEMES } = await load<{ THEMES: Theme[] }>('content/themes.js');
const { SECTIONS, HOME_THEME } = await load<{ SECTIONS: Section[]; HOME_THEME: string }>('content/features.js');
const { SAMPLE_PLUGIN } = await load<{ SAMPLE_PLUGIN: Record<string, string> }>('content/samplePlugin.js');

const featuresOf = (section: Section): Feature[] => [...(section.lead ? [section.lead] : []), ...section.features];
/** The introduction's screenshot, which index.html names. */
const HOME_SHOT = 'home';

const TOKENS: Record<string, string> = {
  page: 'surface-4', lit: 'surface-5', deep: 'ground', ink: 'text-1', ink2: 'text-2', muted: 'text-muted', accent: 'accent',
  violet: 'section-summary', rose: 'section-alerts', sky: 'section-links',
  orchid: 'section-tags', yellow: 'section-stats',
};

/** A theme file's tokens from its first block: the ones for the whole theme. */
function tokensOf(file: string): Record<string, string> {
  const css = readFileSync(resolve(THEME_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const block = css.slice(css.indexOf('{') + 1, css.indexOf('}'));
  return Object.fromEntries([...block.matchAll(/--cp-([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.trim()]));
}

describe('website', () => {
  it('has every built-in theme, under the name Settings shows', () => {
    expect(THEMES.map((t) => [t.id, t.name]).sort()).toEqual(BUILT_IN_THEME_IDS.map((id) => [id, THEME_LABELS[id]]).sort());
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('paints %s in the app’s colours', (id, theme) => {
    const tokens = { ...tokensOf('tokens.css'), ...(id === 'night' ? {} : tokensOf(`themes/${id}.css`)) };
    expect(theme.scheme).toBe(tokens['color-scheme']);
    expect(theme.colors).toEqual(Object.fromEntries(Object.entries(TOKENS).map(([name, token]) => [name, tokens[token]])));
  });

  it('opens in a known theme and gives every link one target', () => {
    expect(THEMES.map((t) => t.id)).toContain(HOME_THEME);
    const html = readFileSync(resolve(ROOT, 'website/index.html'), 'utf8');
    const page = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
    const ids = [...page, ...SECTIONS.flatMap((section) => [section.id, ...featuresOf(section).map((feature) => feature.id)])];
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect([...html.matchAll(/ href="#([^"]+)"/g)].map(([, id]) => id).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('has a screenshot for every feature that shows one, and no others', () => {
    const shown = SECTIONS.flatMap(featuresOf).filter((feature) => feature.shot).map((feature) => feature.id);
    expect(readdirSync(resolve(ROOT, 'website/shots')).sort()).toEqual([HOME_SHOT, ...shown].map((id) => `${id}.webp`).sort());
  });

  it('shows a plugin that works as its label says', async () => {
    const db = tempDb();
    const dir = tempDir();
    mkdirSync(join(dir, 'questions'));
    for (const [file, code] of Object.entries(SAMPLE_PLUGIN)) writeFileSync(join(dir, 'questions', file), code);
    const host = new PluginHost(dir, { db, emit: () => undefined, changed: () => undefined, ai: async () => ({ text: '' }), decider: () => null });
    await host.loadAll();
    expect(host.list().map((p) => [p.id, p.status, p.error])).toEqual([['questions', 'active', null]]);
    expect(JSON.parse(SAMPLE_PLUGIN['plugin.json']!).apiVersion).toBe(PLUGIN_API_VERSION);

    const say = (id: string, content: string): void =>
      host.dispatchMessage({ id, channelId: 'c', authorId: 'u', ts: 1, content, linked: '' }, { via: ARRIVAL.gateway, at: 1, edit: false }, 'message');
    say('asked', 'Ship it on Friday?');
    say('told', 'Shipped.');
    await new Promise((done) => setImmediate(done));
    expect(db.prepare('SELECT message_id, label, text FROM plugin_annotations').all()).toEqual([{ message_id: 'asked', label: 'Question', text: 'Open' }]);
  });
});
