import { bubble, bubblePath, c, circle, dots, rect, times } from './shapes.js';

export const keep = {
  /** On air. */
  live([w, h]) {
    return rect(0, 0, w, h, c('rose')) + bubble(120, 62, 330, 221, c('deep'))
      + [92, 66].map((r, i) => circle(285, 172, r, 'none', `stroke="${c(i ? 'yellow' : 'orchid')}" stroke-width="10"`)).join('') + circle(285, 172, 38, c('rose'));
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
