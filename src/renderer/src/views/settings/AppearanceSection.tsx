// Host presentation with active feature wording.
import { appearanceText } from '@/plugins/presentation';
import { createEffect, createMemo, For, Show } from 'solid-js';
import { CUSTOM_BASE_THEME, THEME_IDS, THEME_LABELS, type ThemeId } from '@shared/settings';
import { gradientImage, wearCustomTheme } from '@/theme/customTheme';
import { appearanceSettings, patchAppearanceSettings } from '@/state/preferences';
import { archiveDensity, setArchiveDensity, type ArchiveDensity } from '@/state/archive';
import { inCompanion } from '@/state/ui';
import { Select } from '@/ui/Select';
import { SolidIcon } from '@/ui/solidIcons';
import { Card, Note, Page, Row, settingsControl as c } from './SettingsLayout';
import { CustomThemeCard } from './CustomThemeCard';
import { PanelColorsCard } from './PanelColorsCard';
import styles from './AppearanceSection.module.css';

/** What each theme is, as the picker describes it. */
const THEME_HINTS = (): Record<ThemeId, string> => ({
  night: 'Navy-slate with an amber accent. Every panel carries equal weight.',
  ...appearanceText(),
  cinnabar: 'Warm lacquer-black with molten vermilion and gold leaf, sharp corners, a top header stripe and IBM Plex type.',
  abyssal: 'Deep ocean blue-black with bioluminescent cyan and sea-emerald, ringed panels and subtle depth shadows.',
  verdigris: 'Dark oxidized bronze-pine with burnished copper and patina teal, framed rounded cards and Atkinson Hyperlegible type.',
  byzantium: 'Velvet aubergine-plum with imperial gold and Tyrian magenta, jewel-toned headers and IBM Plex type.',
  monolith: 'True OLED pitch-black with high-voltage cobalt and volt chartreuse, razor-sharp corners and IBM Plex type.',
  mahogany: 'Warm espresso-walnut with vivid emerald and polished brass, plush framed cards, solid icon tiles and Atkinson Hyperlegible type.',
  garnet: 'Deep oxblood burgundy with vivid ruby-carmine and spun gold, flat jewel-tinted header bands, a top stripe and IBM Plex type.',
  lapis: 'Midnight ultramarine with electric amethyst and lapis cyan in a flush hairline split-pane workspace.',
  lichen: 'Smoked moss-obsidian with electric peridot chartreuse and persimmon, open ringed modular panels and IBM Plex type.',
  tourmaline: 'Deep petrol-teal with electric orchid-magenta and citrine gold, spacious ringed floating cards and Atkinson Hyperlegible type.',
  obsidian: 'True OLED pitch-black with stark studio silver-white, flush zero-gap hairline grid, no header washes and IBM Plex type.',
  carbon: 'Stealth matte carbon-black with electric signal green and gold, tight ringed tiles and IBM Plex type.',
  basalt: 'Warm volcanic charcoal-stone with molten cadmium amber and vermilion, tactile rounded cards, a top stripe and Atkinson Hyperlegible type.',
  titanium: 'Brushed cool gunmetal gray with machined laser cyan and emerald, chamfered ringed panels, uniform tinted headers and IBM Plex Mono.',
  pewter: 'Elevated matte concrete gray with architectural signal yellow and coral-orange, airy gallery cards, open headers, solid icon tiles and IBM Plex type.',
  paper: 'Light. Warm off-white with near-black ink and Atkinson Hyperlegible type, a step larger: long reading, little glare.',
  daylight: 'Light. Cool white with crisp, extra-dark text in Segoe UI, a step larger: bright rooms and small type.',
  custom: 'Your own gradient, or the custom theme you set in Discord. Set it up below.',
});

/** Apply the same contrast adjustments as the window, with the gradient sized to the card. */
function previewGradient(el: HTMLSpanElement) {
  createEffect(() => {
    const custom = appearanceSettings().custom;
    wearCustomTheme(el, custom, (token) => getComputedStyle(el).getPropertyValue(token).trim());
    el.style.setProperty('--cp-custom-gradient', gradientImage(custom));
  });
}

const SWATCHES = ['alerts', 'plans', 'stats', 'rules', 'provider', 'links', 'chat', 'summary', 'tags'];

function ThemeSample() {
  return (
    <span class={styles.sample} aria-hidden="true">
      <span class={styles.channel}>
        # general
        <span class={styles.unread}>2 new</span>
      </span>
      <span class={styles.messages}>
        <span class={styles.author} data-section="summary">Maya</span>
        <span class={styles.time}>10:24</span>
        <span class={styles.message}>Ready for the demo?</span>
        <span class={styles.author} data-section="provider">Alex</span>
        <span class={styles.time}>10:25</span>
        <span class={styles.message}>Just pushed the update.</span>
      </span>
      <span class={styles.composer}>
        Message #general
        <SolidIcon name="send" class={styles.send} />
      </span>
      <span class={styles.palette}>
        <For each={SWATCHES}>{(section) => <span data-section={section} />}</For>
      </span>
    </span>
  );
}

/** The Archive's message layouts, as the picker names them. */
const DENSITIES: { value: ArchiveDensity; label: string }[] = [
  { value: 'cozy', label: 'Cozy: avatars, grouped by author' },
  { value: 'compact', label: 'Compact: one line per message' },
];

/** Settings → Appearance: the app theme and the Archive's layout. Each option previews its own colours and type (data-theme scopes the tokens). */
export function AppearanceSection() {
  const hints = createMemo(THEME_HINTS);
  return (
    <Page id="appearance" title="Appearance" lede="How the app looks. A theme applies to every window right away.">
      <Show when={inCompanion}>
        <Note>This phone's theme and layout: Settings → Look</Note>
      </Show>
      <Show when={!inCompanion}>
        <Card title="Theme">
          <div class={`${styles.themeGrid} ${c.cardBody}`} role="radiogroup" aria-label="Theme">
            <For each={THEME_IDS}>
              {(id) => (
                <label class={styles.themeOption} title={hints()[id]}>
                  <span
                    class={styles.themePreview}
                    data-theme={id === 'custom' ? CUSTOM_BASE_THEME[appearanceSettings().custom.base] : id}
                    data-gradient={id === 'custom' ? '' : undefined}
                    ref={id === 'custom' ? previewGradient : undefined}
                  >
                    <ThemeSample />
                    <span class={styles.themeName}>
                      {THEME_LABELS[id]}
                      <input
                        type="radio"
                        name="theme"
                        value={id}
                        aria-description={hints()[id]}
                        checked={appearanceSettings().theme === id}
                        onChange={() => patchAppearanceSettings({ theme: id })}
                      />
                    </span>
                  </span>
                </label>
              )}
            </For>
          </div>
        </Card>
      </Show>
      <CustomThemeCard />
      <PanelColorsCard />
      <Show when={!inCompanion}>
        <Card title="Archive">
          <Row
            label="Message layout"
            for="archive-density"
            hint="How the Archive lists messages, on this computer and on phones that don’t choose their own."
            control={
              <Select id="archive-density" class={c.select} value={archiveDensity()} options={DENSITIES} onChange={(v) => setArchiveDensity(v as ArchiveDensity)} />
            }
          />
        </Card>
      </Show>
    </Page>
  );
}
