// Hangs the gallery: rooms, labels and pictures from content/, each wall in its theme's colours.
import { picture } from './art/index.js';
import { bubble } from './art/shapes.js';
import { LOBBY_THEME, ROOMS } from './content/rooms.js';
import { SAMPLE_PLUGIN } from './content/samplePlugin.js';
import { THEMES, themeById } from './content/themes.js';
import { hangRows } from './hang.js';

const $ = (id) => document.getElementById(id);

/** The work that repaints the gallery: its picture is the theme picker. */
const THEME_WORK = 'themes';
/** The work whose picture is a real plugin's source, beside what it does. */
const CODE_WORK = 'write';
/** Where the plugin notes lead. */
const PLUGIN_ROOM = 'expand';
const DEFAULT_SHAPE = 'square';
const PLUGIN_NOTES = { public: 'Plugin', unlisted: 'Needs a plugin that is not in the public marketplace' };

const swatch = (theme) => `<button type="button" data-theme-id="${theme.id}" aria-pressed="false" title="${theme.name}" aria-label="${theme.name}"
  style="background:${theme.colors.wall}"><svg viewBox="0 0 100 80" aria-hidden="true">${bubble(17, 12, 66, 44, theme.colors.accent)}</svg></button>`;

const themePicker = () => `<div class="swatches" role="group" aria-label="Themes">${THEMES.map(swatch).join('')}</div>`;

const pluginSource = () => `<div class="source"><div>${Object.entries(SAMPLE_PLUGIN)
  .map(([file, code]) => `<p class="file">${file}</p><pre><code>${code}</code></pre>`).join('')}</div>
  <div class="result"><p>Ship it on Friday?</p><p><b>Question</b> Open</p></div></div>`;

/** Works whose picture is something to use or read, not art/. */
const LIVE_PICTURES = { [THEME_WORK]: themePicker, [CODE_WORK]: pluginSource };

/** A screenshot of the app, which opens at full size. */
const shot = (id, alt) => `<a class="canvas" href="shots/${id}.webp" title="Open full size"><img src="shots/${id}.webp" alt="${alt}" loading="lazy" decoding="async"></a>`;

const recipeHtml = (recipe) => `<tr><td>${recipe.when}</td><td>${recipe.if ?? ''}</td>
  <td>${recipe.then.map((action) => `<span class="does ${action.does}">${action.text}</span>`).join('')}</td></tr>`;

const featureHtml = (feature) => `<article class="feature" id="${feature.id}" style="--ratio:${feature.size[0] / feature.size[1]}">
  ${shot(feature.id, feature.shot)}
  <div class="label"><h3>${feature.title}</h3><p>${feature.text}</p>
    <table><thead><tr><th scope="col">When</th><th scope="col">If it</th><th scope="col">Then</th></tr></thead><tbody>${feature.recipes.map(recipeHtml).join('')}</tbody></table></div>
</article>`;

function workHtml(work) {
  const { shape } = work;
  const isPicker = work.id === THEME_WORK;
  const live = LIVE_PICTURES[work.id];
  return `<article class="work ${shape} ${live ? 'live' : ''} ${work.shot ? 'shot' : ''}" id="${work.id}">
    ${work.shot ? shot(work.id, work.shot) : `<div class="canvas">${live?.() ?? picture(work.id, shape)}</div>`}
    <div class="label"><h3>${work.title}</h3><p>${work.text}</p>
      ${isPicker ? '<button type="button" class="quiet" id="restore" hidden>Put the walls back</button>' : ''}
      ${work.plugin ? `<p class="fine"><a href="#${PLUGIN_ROOM}">${PLUGIN_NOTES[work.plugin]}</a></p>` : ''}</div>
  </article>`;
}

const wallHtml = (works) => hangRows(works.map((work) => ({ ...work, shape: work.shape ?? DEFAULT_SHAPE })))
  .map((row) => `<div class="row">${row.map(workHtml).join('')}</div>`).join('');

const roomHtml = (room) => `<section class="room" id="${room.id}" data-room-theme="${room.theme}">
  <header><h2>${room.name}</h2><p>${room.intro}</p><p class="fine paint"></p></header>
  ${room.feature ? featureHtml(room.feature) : ''}
  <div class="wall">${wallHtml(room.works)}</div>
</section>`;

/** Every work in a room, its feature first. */
const worksOf = (room) => [...(room.feature ? [room.feature] : []), ...room.works];

const planHtml = (room) => `<section data-room-theme="${room.theme}" style="--works:${worksOf(room).length}">
  <h3><a href="#${room.id}">${room.name}</a></h3>
  <ul>${worksOf(room).map((work) => `<li><a href="#${work.id}">${work.title}</a></li>`).join('')}</ul>
</section>`;

function paint(el, theme) {
  el.style.colorScheme = theme.scheme;
  for (const [name, value] of Object.entries(theme.colors)) el.style.setProperty(`--${name}`, value);
}

/** Paints every wall in one theme, or each in its own when `id` is null. */
function paintGallery(id) {
  for (const el of document.querySelectorAll('[data-room-theme], [data-lobby]')) {
    const theme = themeById(id ?? el.dataset.roomTheme ?? LOBBY_THEME);
    paint(el, theme);
    const caption = el.querySelector('.paint');
    if (caption) caption.textContent = `Walls in the ${theme.name} theme`;
  }
  paint(document.body, themeById(id ?? LOBBY_THEME));
  for (const button of document.querySelectorAll('[data-theme-id]')) button.setAttribute('aria-pressed', String(button.dataset.themeId === id));
  $('restore').hidden = id === null;
}

$('rooms-nav').innerHTML = ROOMS.map((room) => `<a href="#${room.id}">${room.name}</a>`).join('');
$('floor-plan').innerHTML = ROOMS.map(planHtml).join('');
$('rooms').innerHTML = ROOMS.map(roomHtml).join('');
paintGallery(null);

$(THEME_WORK).addEventListener('click', (event) => {
  const chosen = event.target.closest('[data-theme-id]');
  if (chosen) paintGallery(chosen.dataset.themeId);
  if (event.target.id === 'restore') {
    paintGallery(null);
    document.querySelector('[data-theme-id]').focus({ preventScroll: true });
  }
});

// The rooms are drawn after the browser looked for the link's target, so go there again.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
