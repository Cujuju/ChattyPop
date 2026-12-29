// Builds the feature cards, the feature list, the example rules and the sample plugin from content/.
import { FEATURES, RULES } from './content/features.js';
import { SAMPLE_PLUGIN } from './content/samplePlugin.js';
import { icon } from './icons.js';

const $ = (id) => document.getElementById(id);

const cardHtml = ({ id, title, text, icon: name, color, shot, wide }) => `<article class="card ${wide ? 'wide' : ''}" id="${id}" style="--color:var(--${color})">
  <header>${icon(name)}<h3>${title}</h3><p>${text}</p></header>
  <a href="shots/${id}.webp" title="Open full size"><img src="shots/${id}.webp" alt="${shot}" loading="lazy" decoding="async"></a>
</article>`;

const itemHtml = ({ id, title, text, icon: name, color }) => `<li id="${id}" style="--color:var(--${color})">${icon(name)}<div><h3>${title}</h3><p>${text}</p></div></li>`;

const ruleHtml = ({ when, then }) => `<li><p>${when}</p><p>${then.map(({ text, color }) => `<span class="chip" style="--color:var(--${color})">${text}</span>`).join('')}</p></li>`;

$('cards').innerHTML = FEATURES.filter((feature) => feature.shot).map(cardHtml).join('');
$('more').innerHTML = FEATURES.filter((feature) => !feature.shot).map(itemHtml).join('');
$('examples').innerHTML = RULES.map(ruleHtml).join('');
$('source').innerHTML = Object.entries(SAMPLE_PLUGIN).map(([file, code]) => `<p>${file}</p><pre><code>${code}</code></pre>`).join('');

// The features are built after the browser looked for the link's target, so go there again.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
