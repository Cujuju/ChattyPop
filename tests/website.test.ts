// The website: links, screenshots and icons resolve, and its sample plugin works.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLUGIN_API_VERSION } from '@shared/plugins';
import { BUILT_IN_THEME_IDS } from '@shared/settings';
import { ARRIVAL } from '../src/core/arrival';
import { PluginHost } from '../src/core/plugins/host';
import { tempDb, tempDir } from './helpers';

const ROOT = resolve(import.meta.dirname, '..');

interface Feature { id: string; text: string; icon: string; color: string; shot?: string }

/** The site is plain JavaScript outside every tsconfig, so its modules load by path. */
const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(resolve(ROOT, 'website', file)).href)) as T;
const { FEATURES, RULES } = await load<{ FEATURES: Feature[]; RULES: { then: { color: string }[] }[] }>('content/features.js');
const { SAMPLE_PLUGIN } = await load<{ SAMPLE_PLUGIN: Record<string, string> }>('content/samplePlugin.js');
const { icon } = await load<{ icon: (name: string) => string }>('icons.js');
const html = readFileSync(resolve(ROOT, 'website/index.html'), 'utf8');
const css = readFileSync(resolve(ROOT, 'website/styles.css'), 'utf8');

describe('website', () => {
  it('gives every link one target', () => {
    const ids = [...[...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id!), ...FEATURES.map((feature) => feature.id)];
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect([...html.matchAll(/ href="#([^"]+)"/g)].map(([, id]) => id!).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('has every screenshot it shows, and no others', () => {
    const page = [...html.matchAll(/ src="shots\/([^"]+)"/g)].map(([, file]) => file!);
    const shown = FEATURES.filter((feature) => feature.shot).map((feature) => `${feature.id}.webp`);
    expect(readdirSync(resolve(ROOT, 'website/shots')).sort()).toEqual([...page, ...shown].sort());
  });

  it('has every icon and colour it names', () => {
    for (const feature of FEATURES) expect(icon(feature.icon)).toContain('<svg');
    const colors = [...FEATURES, ...RULES.flatMap((rule) => rule.then)].map((item) => item.color);
    expect(colors.filter((color) => !css.includes(`--${color}: #`))).toEqual([]);
  });

  it('counts the built-in themes right', () => {
    expect(FEATURES.find((feature) => feature.id === 'themes')!.text).toContain(`${BUILT_IN_THEME_IDS.length} built in`);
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
