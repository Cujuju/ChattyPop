import { bubble, bubblePath, c, circle, dots, line, random, rect, times } from './shapes.js';

export const keep = {
  /** Strata: the newest row is large and near, the oldest small and deep. */
  archive([w, h]) {
    const rows = [[0, 104], [1, 69], [2, 46], [3, 31], [4, 21], [5, 14]];
    const colors = ['yellow', 'apricot', 'rose', 'orchid', 'violet', 'sky'];
    let y = 34;
    const strata = rows.map(([row, size]) => {
      const step = size * 1.72, top = y;
      y += size * 1.36 + 6;
      return times(Math.ceil(w / step) + 1, (i) => bubble(i * step - (row % 2 ? step / 2 : step * 0.18), top, size * 1.49, size, c(colors[row])));
    }).join('');
    return rect(0, 0, w, h, c('deep')) + strata;
  },

  /** On air. */
  live([w, h]) {
    return rect(0, 0, w, h, c('rose')) + bubble(120, 62, 330, 221, c('deep'))
      + [92, 66].map((r, i) => circle(285, 172, r, 'none', `stroke="${c(i ? 'yellow' : 'orchid')}" stroke-width="10"`)).join('') + circle(285, 172, 38, c('rose'));
  },

  edits([w, h]) {
    return `<clipPath id="art-edits"><path d="${bubblePath(118, 138, 236, 158)}"/></clipPath>` + rect(0, 0, w, h, c('apricot'))
      + bubble(44, 62, 236, 158, c('deep'))
      + bubble(118, 138, 236, 158, c('rose'))
      + line(bubblePath(44, 62, 236, 158), c('deep'), 4, 'stroke-dasharray="2 11" stroke-linecap="round" clip-path="url(#art-edits)"')
      + dots(118, 138, 236, 158, c('deep'));
  },

  /** A contact sheet: suns, hills, doors, waves. */
  attachments([w, h]) {
    const next = random('attachments'), size = 80;
    const motifs = [
      (x, y, a) => circle(x + 40, y + 40, 26, a),
      (x, y, a) => `<path d="M${x} ${y + 80}L${x + 40} ${y + 24}L${x + 80} ${y + 80}Z" fill="${a}"/>`,
      (x, y, a) => `<path d="M${x} ${y}A80 80 0 0 1 ${x + 80} ${y + 80}H${x}Z" fill="${a}"/>`,
      (x, y, a) => `<path d="M${x} ${y + 40}A40 40 0 0 1 ${x + 80} ${y + 40}Z" fill="${a}"/>` + rect(x, y + 40, 80, 40, a, 'opacity=".45"'),
      (x, y, a) => bubble(x + 14, y + 18, 52, 35, a),
      (x, y, a) => times(4, (i) => rect(x + i * 20, y, 10, 80, a)),
    ];
    const order = ['sky', 'yellow', 'rose', 'deep', 'teal', 'orchid', 'ink'];
    let last = 0;
    return times(5, (row) => times(7, (col) => {
      const ground = (last + 1 + Math.floor(next() * (order.length - 2))) % order.length;
      last = ground;
      const mark = (ground + 1 + Math.floor(next() * (order.length - 2))) % order.length;
      return rect(col * size, row * size, size, size, c(order[ground])) + motifs[Math.floor(next() * motifs.length)](col * size, row * size, c(order[mark]));
    }));
  },

  /** After Albers: each layer keeps less than the one around it. */
  history([w, h]) {
    const layers = ['peri', 'violet', 'orchid', 'rose', 'apricot', 'yellow'];
    return rect(0, 0, w, h, c('deep')) + layers.map((hue, i) => {
      const width = 380 - i * 66;
      return bubble((w - width) / 2, 40 + i * 41, width, width * 0.72, c(hue));
    }).join('');
  },

  /** After Riley: the bubble is there only where the bars slip. */
  privacy([w, h]) {
    const bar = 14;
    const bars = (shift) => times(w / bar / 2 + 2, (i) => rect(i * bar * 2 + shift - bar, 0, bar, h, c('deep')));
    return `<clipPath id="art-privacy"><path d="${bubblePath(130, 76, 300, 201)}"/></clipPath>`
      + rect(0, 0, w, h, c('sky')) + bars(0)
      + `<g clip-path="url(#art-privacy)">${rect(0, 0, w, h, c('sky'))}${bars(bar)}</g>`;
  },

  /** Counterchange: what leaves one side arrives on the other. */
  exchange([w, h]) {
    const shape = [80, 100, 240, 161];
    return `<clipPath id="art-exchange-in"><rect width="200" height="400"/></clipPath><clipPath id="art-exchange-out"><rect x="200" width="200" height="400"/></clipPath>`
      + rect(0, 0, w, h, c('deep')) + rect(0, 0, 200, h, c('teal'))
      + `<g clip-path="url(#art-exchange-in)">${bubble(...shape, c('deep'))}${dots(...shape, c('teal'))}</g>`
      + `<g clip-path="url(#art-exchange-out)">${bubble(...shape, c('teal'))}${dots(...shape, c('deep'))}</g>`;
  },
};
