import { bubble, bubblePath, c, circle, line, rect, times } from './shapes.js';

export const notice = {
  /** The fourth result goes to the top; its old place stays marked. */
  rerank([w, h]) {
    const place = (i) => [64, 128 + i * 64, 74, 42];
    return rect(0, 0, w, h, c('violet')) + times(4, (i) => i === 2
      ? line(bubblePath(...place(i)), c('deep'), 4, 'stroke-dasharray="2 9" stroke-linecap="round"')
      : bubble(...place(i), c('deep')) + rect(160, 140 + i * 64, [84, 60, 0, 72][i], 12, c('deep'), 'rx="6"'))
      + line('M56 277C8 240 8 120 60 68', c('yellow'), 5) + bubble(58, 28, 116, 74, c('yellow')) + rect(190, 56, 72, 14, c('yellow'), 'rx="7"');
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
};
