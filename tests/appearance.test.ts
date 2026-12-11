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
    expect(read('tokens.css')).toContain(`[data-theme='${DEFAULT_APPEARANCE_SETTINGS.theme}']`);
    const index = read('index.css');
    for (const id of BUILT_IN_THEME_IDS.filter((t) => t !== DEFAULT_APPEARANCE_SETTINGS.theme)) {
      expect(index).toContain(`@import './themes/${id}.css';`);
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

  it('insets Archive segments by the radius difference, with no extra track padding', () => {
    const bridge = read('bridge/seg-buttons.css');
    const track = bridge.match(/\.csb-group\.cp-archive-switch\s*\{([^}]+)\}/)?.[1];
    expect(track).toContain('--cp-seg-track-w: calc(var(--cp-radius-md) - var(--seg-radius))');
    expect(track).toContain('padding: 0;');
    expect(bridge).toContain('height: calc(var(--cp-btn-h-sm) - 2 * var(--cp-seg-track-w))');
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
