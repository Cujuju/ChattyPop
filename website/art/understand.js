import { bubble, c, circle, dots, line, random, rect, star, times } from './shapes.js';

const CLAIMS = 5;

export const understand = {
  /** Citations: each line of the recap runs back to the message it came from. */
  summaries([w, h]) {
    const next = random('summary'), cols = 11, rows = 8;
    const cited = [[2, 1], [7, 0], [5, 3], [8, 5], [3, 6]];
    const box = [760, 62, 380, 255];
    const at = (col, row) => [28 + col * 54 + (row % 2) * 20, 26 + row * 54];
    const claimY = (i) => box[1] + 48 + i * 40;
    const crowd = times(rows, (row) => times(cols, (col) => {
      const [x, y] = at(col, row);
      return cited.some(([a, b]) => a === col && b === row) ? '' : bubble(x, y, 36, 24, c('deep'), { flip: next() > 0.6 });
    }));
    const threads = cited.map(([col, row], i) => {
      const [x, y] = at(col, row);
      return line(`M${x + 34} ${y + 12}C${x + 240} ${y + 12} 640 ${claimY(i)} ${box[0] + 44} ${claimY(i)}`, c('yellow'), 3)
        + bubble(x - 4, y - 3, 45, 30, c('yellow'));
    }).join('');
    const claims = times(CLAIMS, (i) => circle(box[0] + 44, claimY(i), 9, c('yellow')) + rect(box[0] + 70, claimY(i) - 6, [250, 190, 268, 150, 220][i], 12, c('ink'), 'rx="6"'));
    return rect(0, 0, w, h, c('violet')) + crowd + bubble(...box, c('deep')) + threads + claims;
  },

  /** After Warhol: the same message, four ways. */
  providers() {
    const pairs = [['orchid', 'deep', 'yellow'], ['yellow', 'violet', 'deep'], ['teal', 'yellow', 'deep'], ['deep', 'orchid', 'teal']];
    return pairs.map(([ground, body, mark], i) => {
      const x = (i % 2) * 200, y = Math.floor(i / 2) * 200;
      return rect(x, y, 200, 200, c(ground)) + bubble(x + 32, y + 46, 136, 91, c(body)) + dots(x + 32, y + 46, 136, 91, c(mark));
    }).join('');
  },

  /** Sound on the left settles into lines of text on the right. */
  transcription([w, h]) {
    const heights = [40, 92, 150, 236, 178, 290, 214, 128, 196, 84, 46];
    const words = [[214, 96], [150, 150], [226, 204], [118, 258]];
    return rect(0, 0, w, h, c('orchid'))
      + heights.map((tall, i) => rect(34 + i * 24, h / 2 - tall / 2, 13, tall, c('deep'), 'rx="6.5"')).join('')
      + words.map(([width, y]) => rect(306, y + 16, width, 13, c('deep'), 'rx="6.5"')).join('');
  },

  /** A month of messages; five of them were promises. */
  plans([w, h]) {
    const kept = [[1, 0], [3, 1], [0, 3], [4, 3], [2, 5]];
    return rect(0, 0, w, h, c('apricot')) + times(6, (row) => times(5, (col) => {
      const x = 40 + col * 55, y = 52 + row * 58;
      return kept.some(([a, b]) => a === col && b === row) ? bubble(x - 24, y - 18, 48, 32, c('deep')) : circle(x, y, 7, c('deep'), 'opacity=".55"');
    }));
  },

  /** Halftone: the shape is in the dots. */
  'image-text'([w, h]) {
    const n = 20, step = w / n;
    const inside = (x, y) => (x > 70 && x < 330 && y > 95 && y < 265) || (x > 122 && x < 190 && y >= 265 && y - 265 < 190 - x);
    return rect(0, 0, w, h, c('sky')) + times(n, (row) => times(n, (col) => {
      const x = (col + 0.5) * step, y = (row + 0.5) * step;
      return circle(x, y, inside(x, y) ? 9.4 : 3, c('deep'));
    }));
  },

  /** One message in two alphabets. */
  translation([w, h]) {
    const marks = (x, y, fill) => `<g ${fill ? `fill="${c('deep')}"` : `fill="none" stroke="${c('deep')}" stroke-width="7"`}>`
      + `<circle cx="${x}" cy="${y}" r="21"/><rect x="${x + 43}" y="${y - 20}" width="40" height="40"/><path d="M${x + 129} ${y - 23}l25 43h-50z"/></g>`;
    return rect(0, 0, w, h, c('deep'))
      + bubble(38, 48, 264, 150, c('lime')) + marks(106, 123, true)
      + bubble(258, 180, 264, 150, c('orchid'), { flip: true }) + marks(326, 255, false);
  },

  /** Yes, no, yes. */
  jev([w, h]) {
    const next = random('jev!');
    return rect(0, 0, w, h, c('yellow')) + times(5, (row) => times(5, (col) => {
      const x = 56 + col * 72, y = 56 + row * 72;
      if (row === 2 && col === 3) return star(x, y, 38, c('violet'));
      return next() > 0.52 ? circle(x, y, 24, c('deep')) : circle(x, y, 21, 'none', `stroke="${c('deep')}" stroke-width="6"`);
    }));
  },

  usage([w, h]) {
    const arcs = [[118, 0.82, 'violet'], [90, 0.46, 'teal'], [62, 0.64, 'yellow'], [34, 0.24, 'rose']];
    return rect(0, 0, w, h, c('deep')) + `<g transform="rotate(-90 150 200)">` + arcs.map(([r, part, hue]) => {
      const round = 2 * Math.PI * r;
      return circle(150, 200, r, 'none', `stroke="${c('lit')}" stroke-width="20"`)
        + circle(150, 200, r, 'none', `stroke="${c(hue)}" stroke-width="20" stroke-linecap="round" stroke-dasharray="${round * part} ${round}"`);
    }).join('') + '</g>';
  },
};
