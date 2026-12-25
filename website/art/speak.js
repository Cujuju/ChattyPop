import { bubble, bubblePath, c, circle, dots, line, rect, star, times } from './shapes.js';

export const speak = {
  /** Six things to say without a word. */
  compose([w, h]) {
    const panels = [
      ['yellow', 'deep', (x) => dots(x - 85, 160, 170, 114, c('yellow'))],
      ['rose', 'deep', (x) => `<path d="M${x} 262C${x - 78} 212 ${x - 46} 158 ${x} 190C${x + 46} 158 ${x + 78} 212 ${x} 262Z" fill="${c('rose')}"/>`],
      ['teal', 'deep', (x) => circle(x - 26, 200, 10, c('teal')) + circle(x + 26, 200, 10, c('teal')) + line(`M${x - 38} 226A40 40 0 0 0 ${x + 38} 226`, c('teal'), 11, 'stroke-linecap="round"')],
      ['violet', 'deep', (x) => `<path d="M${x - 22} 180L${x + 36} 217L${x - 22} 254Z" fill="${c('violet')}"/>`],
      ['apricot', 'deep', (x) => star(x, 217, 50, c('apricot'))],
      ['sky', 'deep', (x) => line(`M${x + 44} 246V212H${x - 30}M${x - 8} 186L${x - 34} 212L${x - 8} 238`, c('sky'), 12, 'stroke-linejoin="round" stroke-linecap="round"')],
    ];
    const width = w / panels.length;
    return panels.map(([ground, body, mark], i) => {
      const x = i * width;
      return rect(x, 0, width + 1, h, c(ground)) + bubble(x + 15, 160, 170, 114, c(body), { flip: i % 2 === 1 }) + mark(x + width / 2);
    }).join('');
  },

  /** Two bubbles, an eye each: a tête-à-tête. */
  dms([w, h]) {
    return rect(0, 0, w, h, c('sky')) + bubble(-90, 86, 270, 181, c('deep'), { flip: true }) + bubble(220, 86, 270, 181, c('yellow'))
      + circle(128, 150, 17, c('sky')) + circle(272, 150, 17, c('deep'));
  },

  commands([w, h]) {
    const half = (side) => `<clipPath id="art-commands-${side}"><path d="${side === 'a' ? 'M0 0H232L68 400H0Z' : 'M232 0H300V400H68Z'}"/></clipPath>`;
    return half('a') + half('b') + rect(0, 0, w, h, c('deep'))
      + `<g clip-path="url(#art-commands-a)">${bubble(30, 92, 240, 161, c('lime'))}</g>`
      + `<g clip-path="url(#art-commands-b)">${bubble(30, 132, 240, 161, c('orchid'))}</g>`
      + line('M240 -20L60 420', c('ink'), 24);
  },

  /** Written by day, sent after dark. */
  scheduled([w, h]) {
    const n = 7;
    return rect(0, 0, w, h, c('apricot')) + rect(280, 0, 280, h, c('deep')) + times(n, (i) => {
      const angle = Math.PI * (1 - i / (n - 1)), x = 280 + 212 * Math.cos(angle), y = 300 - 190 * Math.sin(angle);
      return bubble(x - 27, y - 18, 54, 36, c(i < 3 ? 'deep' : i === 3 ? 'rose' : 'apricot'));
    }) + `<path d="M224 300A56 56 0 0 1 336 300Z" fill="${c('yellow')}"/>` + rect(0, 300, w, 100, c('rose'));
  },

  polls([w, h]) {
    const answers = [[440, 'yellow'], [286, 'deep'], [164, 'deep']];
    return rect(0, 0, w, h, c('violet')) + answers.map(([width, hue], i) =>
      `<path d="${bubblePath(0, 0, 124, 72)}" transform="translate(${width - 84} ${44 + i * 112})" fill="${c(hue)}"/>` + rect(0, 44 + i * 112, width - 40, 72, c(hue))).join('')
      + star(446, 80, 24, c('violet'));
  },
};
