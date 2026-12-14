import { readFileSync } from 'node:fs';
import { archiveRoom, panelIdentity } from '../src/renderer/src/panels/titles';
import { DM_CHANNEL_TYPE, GROUP_DM_CHANNEL_TYPE, GUILD_TEXT_CHANNEL_TYPE } from '../src/shared/discord';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_THEME_IDS, DEFAULT_APPEARANCE_SETTINGS, DEFAULT_CUSTOM_THEME, builtInTheme, normalizeAppearanceSettings, normalizeCustomTheme } from '../src/shared/settings';

const THEME_DIR = resolve(__dirname, '../src/renderer/src/theme');
const read = (rel: string): string => readFileSync(resolve(THEME_DIR, rel), 'utf8');

describe('appearance settings', () => {
  it('normalizes anything to a known theme, defaulting to night', () => {
    expect(normalizeAppearanceSettings(undefined)).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(normalizeAppearanceSettings({ theme: 'sepia' })).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(normalizeAppearanceSettings({ theme: 'tide', extra: 1 })).toEqual({ theme: 'tide', custom: DEFAULT_CUSTOM_THEME, panelColors: {}, savedColors: [] });
  });

  it('every theme id is styled: night by tokens.css, the rest by an imported themes/<id>.css', () => {
    // Partial themes (e.g. Daylight has no font override) need the defaults on every preview.
    expect(read('tokens.css')).toMatch(/\[data-theme\]\s*\{[^}]*--cp-font-sans:/);
    const index = read('index.css');
    const pair = read('pair.css');
    for (const id of BUILT_IN_THEME_IDS.filter((t) => t !== DEFAULT_APPEARANCE_SETTINGS.theme)) {
      expect(index).toContain(`@import './themes/${id}.css';`);
      expect(pair).toContain(`@import './themes/${id}.css';`);
      expect(read(`themes/${id}.css`)).toContain(`[data-theme='${id}'] {`);
    }
  });

  it('a custom theme keeps valid stops, clamps its numbers and wears its base theme', () => {
    const custom = normalizeCustomTheme({ colors: ['#1A0425', 'red', '#a418b9'], angle: 400, baseMix: -5, base: 'light' });
    expect(custom).toEqual({ colors: ['#1a0425', '#a418b9'], angle: 359, baseMix: 0, base: 'light' });
    expect(normalizeCustomTheme({ colors: ['#ffffff'] }).colors).toEqual(DEFAULT_CUSTOM_THEME.colors);
    expect(builtInTheme({ theme: 'custom', custom })).toBe('daylight');
    expect(builtInTheme({ theme: 'tide', custom })).toBe('tide');
  });

  it('names only visible Archive server channels, never a DM, missing selection or stale Live selection', () => {
    const room = { kind: GUILD_TEXT_CHANNEL_TYPE, name: 'general', guildName: 'Studio' };
    expect(archiveRoom('archive', room)).toEqual(room);
    expect(archiveRoom('live', room)).toBeUndefined();
    expect(archiveRoom('archive', undefined)).toBeUndefined();
    for (const kind of [DM_CHANNEL_TYPE, GROUP_DM_CHANNEL_TYPE]) expect(archiveRoom('archive', { ...room, kind })).toBeUndefined();
  });

  it('insets every desktop segment by the radius difference, with no extra track padding', () => {
    const bridge = read('bridge/seg-buttons.css');
    const desktop = bridge.match(/:root:not\(\[data-surface='companion'\]\)\s*\{([^}]+)\}/)?.[1];
    expect(desktop).toContain('--cp-seg-track-w: calc(var(--cp-radius-md) - var(--seg-radius))');
    expect(desktop).toContain('--cp-seg-pad: 0px;');
    // Groups read the track from tokens, so a look class (expressionTabs) or a cp-stroke group can opt out.
    expect(bridge).toMatch(/\.csb-group \{[^}]*background: var\(--cp-seg-track-bg\);[^}]*box-shadow: var\(--cp-seg-track-shadow\);/);
    expect(read('look/controls.module.css')).toMatch(/\.expressionTabs \{[^}]*--cp-seg-track-shadow: none;[^}]*--cp-seg-selected-edge: none;/);
    for (const size of ['--cp-chip-h', '--cp-btn-h-sm', '--cp-btn-h']) {
      expect(bridge).toContain(`height: calc(var(${size}) - 2 * var(--cp-seg-pad) - 2 * var(--cp-seg-track-w))`);
    }
  });

  it('styles every panel header from tokens: no section selectors, desktop stripe and tile off, the phone restoring both', () => {
    const header = read('../ui/PanelHeader.module.css');
    expect(header).not.toMatch(/\.header:is\(\[data-section=/);
    expect(header).toContain('box-shadow: inset 0 var(--cp-header-stripe-h) 0 var(--cp-section), var(--cp-header-lines);');
    expect(header).toContain('var(--cp-header-wash-mix)');
    const tokens = read('tokens.css');
    expect(tokens).toMatch(/--cp-header-stripe-h: 0px;/);
    expect(tokens).toMatch(/--cp-header-tile-mix: 0%;/);
    const phone = tokens.match(/\n\[data-surface='companion'\]\s*\{([^}]+)\}/)?.[1];
    expect(phone).toContain('--cp-header-stripe-h: var(--cp-section-stripe-h);');
    expect(phone).toContain('--cp-header-tile-mix: var(--cp-section-tile-mix);');
    // The phone block must load before the themes, so a theme's own header tokens still win there.
    const index = read('index.css');
    expect(index.indexOf("@import './tokens.css';")).toBeLessThan(index.indexOf("@import './themes/"));
  });

  it('derives Send radius and inset from the same outside gap, accounting for the rendered stroke', () => {
    const sizes = read('sizes.css');
    expect(sizes).toContain('--cp-composer-send-gap: calc((var(--cp-composer-h) - var(--cp-composer-send)) / 2)');
    expect(sizes).toContain('--cp-composer-send-radius: calc(var(--cp-composer-radius) - var(--cp-composer-send-gap))');
    expect(read('look/messageBox.module.css')).toContain('--cp-composer-send-inset: calc(var(--cp-composer-send-gap) - var(--cp-stroke-w))');
  });

  it('a panel carries its own id as its colour key, so plugin panels sharing a section colour one by one', () => {
    expect(panelIdentity('plugin:acme:feed')).toEqual({ 'data-section': 'plugin', 'data-panel-color': 'plugin:acme:feed' });
    expect(panelIdentity('summary')).toEqual({ 'data-section': 'summary', 'data-panel-color': 'summary' });
  });
});
