import { bubble, bubblePath, c, circle, dots, line, rect, times } from './shapes.js';

const outline = (box, stroke, attrs = '') => line(bubblePath(...box), stroke, 17, attrs);

export const notice = {
  /** One lens over a crowd. */
  search([w, h]) {
    const crowd = (size, hue, only) => times(Math.ceil(h / (size * 1.6)) + 1, (row) => times(Math.ceil(w / (size * 1.95)) + 1, (col) =>
      bubble(col * size * 1.95 - (row % 2) * size, row * size * 1.6 - size * 0.4, size * 1.49, size, only?.(row, col) ? c('rose') : c(hue))));
    return `<clipPath id="art-search"><circle cx="790" cy="230" r="190"/></clipPath>`
      + rect(0, 0, w, h, c('deep')) + crowd(30, 'lit')
      + `<g clip-path="url(#art-search)">${rect(0, 0, w, h, c('yellow'))}${crowd(78, 'deep', (row, col) => row === 2 && col === 5)}</g>`
      + circle(790, 230, 190, 'none', `stroke="${c('ink')}" stroke-width="12"`)
      + line('M929 369L1050 490', c('ink'), 30);
  },

  /** The fourth result goes to the top; its old place stays marked. */
  rerank([w, h]) {
    const place = (i) => [64, 128 + i * 64, 74, 42];
    return rect(0, 0, w, h, c('violet')) + times(4, (i) => i === 2
      ? line(bubblePath(...place(i)), c('deep'), 4, 'stroke-dasharray="2 9" stroke-linecap="round"')
      : bubble(...place(i), c('deep')) + rect(160, 140 + i * 64, [84, 60, 0, 72][i], 12, c('deep'), 'rx="6"'))
      + line('M56 277C8 240 8 120 60 68', c('yellow'), 5) + bubble(58, 28, 116, 74, c('yellow')) + rect(190, 56, 72, 14, c('yellow'), 'rx="7"');
  },

  /** Five go in; the gates let one through. */
  rules([w, h]) {
    const stops = [150, 270, null, 150, 390];
    const gates = [150, 270, 390];
    return rect(0, 0, w, h, c('lime'))
      + stops.map((stop, i) => {
        const y = 56 + i * 72;
        return line(`M0 ${y}H${stop ?? 430}`, c('deep'), 9) + (stop ? circle(stop - 16, y, 16, c('deep')) : '');
      }).join('')
      + gates.map((x) => rect(x, 0, 13, 172, c('deep')) + rect(x, 228, 13, h, c('deep'))).join('')
      + bubble(424, 155, 118, 79, c('rose')) + dots(424, 155, 118, 79, c('deep'));
  },

  alerts([w, h]) {
    return rect(0, 0, w, h, c('rose')) + bubble(-70, 130, 372, 250, c('deep')) + circle(296, 126, 78, c('yellow'));
  },

  tags([w, h]) {
    const tag = (x, y, turn, hue) => `<g transform="translate(${x} ${y}) rotate(${turn})"><path d="M0 0L24 -26H150V26H24Z" fill="${c(hue)}"/>${circle(26, 0, 7, c('deep'))}</g>`;
    return rect(0, 0, w, h, c('orchid')) + bubble(-60, 44, 250, 168, c('deep'))
      + tag(120, 92, 12, 'yellow') + tag(112, 158, 34, 'teal') + tag(84, 204, 60, 'ink');
  },

  /** A chain: each bubble passes over the next, then under it. */
  links([w, h]) {
    const rings = [0, 1, 2, 3].map((i) => [28 + i * 112, 122 + (i % 2) * 24, 164, 110]);
    const hue = (i) => c(i % 2 ? 'ink' : 'deep');
    return `<clipPath id="art-links"><rect width="${w}" height="190"/></clipPath>` + rect(0, 0, w, h, c('sky'))
      + rings.map((box, i) => outline(box, hue(i))).join('')
      + `<g clip-path="url(#art-links)">${rings.map((box, i) => outline(box, hue(i))).reverse().join('')}</g>`;
  },

  /** Two exchanges braided through one channel. */
  conversations([w, h]) {
    const strand = (sign, hue, flip) => {
      const x = (y) => 200 + sign * 96 * Math.sin((y / h) * Math.PI * 2.5);
      const path = Array.from({ length: 41 }, (_, i) => `${i ? 'L' : 'M'}${x(i * 10).toFixed(1)} ${i * 10}`).join('');
      return line(path, c(hue), 12) + [80, 240, 400].map((y) => bubble(x(y) - 45, y - 32, 90, 60, c(hue), { flip })).join('');
    };
    return rect(0, 0, w, h, c('deep')) + strand(1, 'teal', false) + strand(-1, 'rose', true);
  },

  /** A group portrait: heads, with bubbles for shoulders. */
  people([w, h]) {
    const sitters = [[104, 176, 0.8, 'violet'], [296, 176, 0.8, 'rose'], [200, 226, 1.1, 'yellow']];
    return rect(0, 0, w, h, c('teal')) + sitters.map(([x, y, scale, hue]) =>
      bubble(x - 92 * scale, y + 58 * scale, 184 * scale, 220, c(hue), { attrs: `stroke="${c('teal')}" stroke-width="10"` }) + circle(x, y, 48 * scale, c(hue))).join('');
  },

  /** A week of hours: quiet mornings, loud evenings. */
  analytics([w, h]) {
    const cols = 16;
    return rect(0, 0, w, h, c('yellow')) + times(7, (row) => times(cols, (col) => {
      const evening = Math.exp(-((col - 11.5) ** 2) / 9), noon = 0.5 * Math.exp(-((col - 5) ** 2) / 5);
      const day = [0.6, 0.7, 0.55, 0.8, 1, 0.95, 0.65][row];
      const peak = row === 4 && col === 11;
      return circle(33 + col * 33, 46 + row * 51, 3 + 17 * Math.min(1, (evening + noon) * day), c(peak ? 'rose' : 'deep'));
    }));
  },

  bookmarks([w, h]) {
    return rect(0, 0, w, h, c('peri')) + `<path d="M62 0H190V292L126 236L62 292Z" fill="${c('deep')}"/>`
      + circle(212, 292, 66, c('yellow')) + line('M212 252V292L242 310', c('deep'), 11, 'stroke-linecap="round" stroke-linejoin="round"');
  },
};
