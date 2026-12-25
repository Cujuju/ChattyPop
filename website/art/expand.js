import { bubble, bubblePath, c, circle, dots, line, rect, times } from './shapes.js';

const name = (x, y, text, fill) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-family="var(--display)" font-weight="700" font-size="31" text-anchor="middle">${text}</text>`;

export const expand = {
  /** The core is a slab with sockets; each plugin's tail is its plug, and yours is on its way in. */
  parts([w, h]) {
    const plugins = [['Summaries', 'violet'], ['Alerts', 'rose'], ['Links', 'sky'], ['Claude', 'apricot'], ['Yours', 'yellow']];
    const pitch = w / plugins.length, body = [214, 143], top = 316;
    const box = (i) => [i * pitch + (pitch - body[0]) / 2, top - body[1], ...body];
    return rect(0, 0, w, h, c('deep')) + rect(0, top + 8, w, h, c('teal'))
      + plugins.map((_, i) => line(bubblePath(...box(i)), c('deep'), 16) + bubble(...box(i), c('deep'))).join('')
      + plugins.map(([label, hue], i) => {
        const [x, y, bw, bh] = box(i);
        const art = bubble(x, y, bw, bh, c(hue)) + name(x + bw / 2, y + bh / 2 + 11, label, c('deep'));
        return i === plugins.length - 1 ? `<g transform="translate(-14 -118) rotate(7 ${x + bw / 2} ${y})">${art}</g>` : art;
      }).join('')
      + name(w / 2, 422, 'The ChattyPop core', c('deep'));
  },

  /** One window, and every opening in it. */
  slots([w, h]) {
    const openings = [[36, 36, 488, 44, 'yellow'], [36, 96, 96, 268, 'rose'], [148, 96, 232, 180, 'violet'], [148, 292, 232, 72, 'lime'], [396, 96, 128, 126, 'sky'], [396, 238, 128, 126, 'orchid']];
    return rect(0, 0, w, h, c('deep')) + openings.map(([x, y, ow, oh, hue]) => rect(x, y, ow, oh, c(hue), 'rx="12"')).join('')
      + bubble(200, 136, 128, 86, c('deep')) + dots(200, 136, 128, 86, c('violet'))
      + [[84, 230], [460, 159], [460, 301], [264, 328]].map(([x, y]) => line(`M${x - 18} ${y}H${x + 18}M${x} ${y - 18}V${y + 18}`, c('deep'), 9, 'stroke-linecap="round"')).join('');
  },

  /** A stall of parts, with one coming off the shelf. */
  marketplaces([w, h]) {
    const goods = ['teal', 'rose', 'violet', null, 'lime', 'sky', 'orchid', 'peri'];
    return rect(0, 0, w, h, c('deep')) + times(8, (i) => `<path d="M${i * 70} 0H${(i + 1) * 70}V64A35 35 0 0 1 ${i * 70} 64Z" fill="${c(i % 2 ? 'ink' : 'rose')}"/>`)
      + goods.map((hue, i) => {
        const x = 40 + (i % 4) * 126, y = 142 + Math.floor(i / 4) * 124;
        return hue ? bubble(x, y, 100, 67, c(hue)) : line(bubblePath(x, y, 100, 67), c('ink'), 4, 'stroke-dasharray="3 9" stroke-linecap="round"');
      }).join('')
      + rect(0, 236, w, 8, c('lit')) + rect(0, 360, w, 8, c('lit')) + `<g transform="rotate(12 470 150)">${bubble(434, 112, 112, 75, c('yellow'))}</g>`;
  },

  /** On, and off. */
  removable([w, h]) {
    const track = (y, on) => rect(80, y, 240, 116, c(on ? 'deep' : 'lit'), 'rx="58"') + circle(on ? 262 : 138, y + 58, 44, c(on ? 'yellow' : 'muted'));
    return rect(0, 0, w, h, c('apricot')) + track(66, true) + track(218, false);
  },
};
