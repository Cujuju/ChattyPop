// Builds the page: sections and features from content/, painted in one of the app's themes.
import { HOME_THEME, SECTIONS } from './content/features.js';
import { SAMPLE_PLUGIN } from './content/samplePlugin.js';
import { THEMES, themeById } from './content/themes.js';

const $ = (id) => document.getElementById(id);

/** The feature whose picture is the theme picker. */
const THEME_FEATURE = 'themes';
/** The feature whose picture is a real plugin's source, beside what it does. */
const CODE_FEATURE = 'write';
/** Where the plugin notes lead. */
const PLUGIN_SECTION = 'expand';
const PLUGIN_NOTES = { public: 'Plugin', unlisted: 'Needs a plugin that is not in the public marketplace' };
/** Width to height of a screenshot. */
const SHOT_RATIO = { normal: 1.4, wide: 2.609 };

const swatch = ({ id, name, colors }) => `<button type="button" data-theme-id="${id}" aria-pressed="false" style="background:${colors.page};color:${colors.ink};--dot:${colors.accent}">${name}</button>`;

const themePicker = () => `<div class="swatches" role="group" aria-label="Themes">${THEMES.map(swatch).join('')}</div>`;

const pluginSource = () => `<div class="source"><div>${Object.entries(SAMPLE_PLUGIN)
  .map(([file, code]) => `<p class="file">${file}</p><pre><code>${code}</code></pre>`).join('')}</div>
  <div class="result"><p>Ship it on Friday?</p><p><b>Question</b> Open</p></div></div>`;

/** Pictures to use or read, in place of a screenshot. */
const LIVE_PICTURES = { [THEME_FEATURE]: themePicker, [CODE_FEATURE]: pluginSource };

const isPictured = (feature) => Boolean(feature.shot) || feature.id in LIVE_PICTURES;

/** A screenshot of the app, which opens at full size. */
const shotHtml = (id, alt) => `<a class="picture" href="shots/${id}.webp" title="Open full size"><img src="shots/${id}.webp" alt="${alt}" loading="lazy" decoding="async"></a>`;

const textHtml = (feature) => `<h3>${feature.title}</h3><p>${feature.text}</p>
  ${feature.id === THEME_FEATURE ? '<button type="button" class="quiet" id="restore" hidden>Put the colors back</button>' : ''}
  ${feature.plugin ? `<p class="fine"><a href="#${PLUGIN_SECTION}">${PLUGIN_NOTES[feature.plugin]}</a></p>` : ''}`;

const picturedHtml = (feature) => `<article class="pictured ${feature.wide ? 'wide' : ''} ${feature.shot ? '' : 'live'}" id="${feature.id}" style="--ratio:${feature.wide ? SHOT_RATIO.wide : SHOT_RATIO.normal}">
  ${feature.shot ? shotHtml(feature.id, feature.shot) : `<div class="picture">${LIVE_PICTURES[feature.id]()}</div>`}
  <div class="text">${textHtml(feature)}</div>
</article>`;

const listedHtml = (feature) => `<article class="text" id="${feature.id}">${textHtml(feature)}</article>`;

const recipeHtml = (recipe) => `<tr><td>${recipe.when}</td><td>${recipe.if ?? ''}</td>
  <td>${recipe.then.map((action) => `<span class="does ${action.does}">${action.text}</span>`).join('')}</td></tr>`;

const leadHtml = (lead) => `<article class="lead" id="${lead.id}" style="--ratio:${lead.size[0] / lead.size[1]}">
  ${shotHtml(lead.id, lead.shot)}
  <div class="text">${textHtml(lead)}
    <table><thead><tr><th scope="col">When</th><th scope="col">If it</th><th scope="col">Then</th></tr></thead><tbody>${lead.recipes.map(recipeHtml).join('')}</tbody></table></div>
</article>`;

function sectionHtml(section) {
  const pictured = section.features.filter(isPictured);
  const listed = section.features.filter((feature) => !isPictured(feature));
  return `<section class="section" id="${section.id}">
    <header><h2>${section.name}</h2><p>${section.intro}</p></header>
    ${section.lead ? leadHtml(section.lead) : ''}
    ${pictured.length ? `<div class="pictures">${pictured.map(picturedHtml).join('')}</div>` : ''}
    ${listed.length ? `<div class="list" style="--columns:${listed.length % 3 ? 4 : 3}">${listed.map(listedHtml).join('')}</div>` : ''}
  </section>`;
}

function paint(id) {
  const theme = themeById(id);
  const root = document.documentElement;
  root.style.colorScheme = theme.scheme;
  for (const [name, value] of Object.entries(theme.colors)) root.style.setProperty(`--${name}`, value);
  for (const button of document.querySelectorAll('[data-theme-id]')) button.setAttribute('aria-pressed', String(button.dataset.themeId === id));
  $('restore').hidden = id === HOME_THEME;
}

$('nav').innerHTML = SECTIONS.map((section) => `<a href="#${section.id}">${section.name}</a>`).join('');
$('features').innerHTML = SECTIONS.map(sectionHtml).join('');
paint(HOME_THEME);

$(THEME_FEATURE).addEventListener('click', (event) => {
  const chosen = event.target.closest('[data-theme-id]');
  if (chosen) paint(chosen.dataset.themeId);
  if (event.target.id === 'restore') {
    paint(HOME_THEME);
    document.querySelector(`[data-theme-id="${HOME_THEME}"]`).focus({ preventScroll: true });
  }
});

// The sections are built after the browser looked for the link's target, so go there again.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
