import { bubble, c, circle, dots, line, rect, times } from './shapes.js';

export const arrange = {
  /** After Mondrian: every panel finds its place, and one is still in the hand. */
  layout([w, h]) {
    const tiles = [
      [0, 0, 170, 460, 'yellow'], [182, 0, 330, 286, 'violet'], [182, 298, 158, 162, 'rose'], [352, 298, 160, 162, 'ink'],
      [524, 0, 300, 140, 'sky'], [1012, 0, 188, 220, 'teal'], [1012, 232, 188, 228, 'apricot'], [836, 298, 164, 162, 'lime'],
    ];
    return rect(0, 0, w, h, c('deep')) + tiles.map(([x, y, tw, th, hue]) => rect(x, y, tw, th, c(hue))).join('')
      + bubble(222, 70, 214, 143, c('deep')) + dots(222, 70, 214, 143, c('violet'))
      + rect(524, 152, 300, 308, c('lit')) + rect(836, 0, 164, 286, c('lit'))
      + `<g transform="rotate(-9 700 270)">${rect(590, 176, 292, 196, c('orchid'))}${rect(590, 176, 292, 30, c('deep'), 'opacity=".28"')}${circle(612, 191, 6, c('ink'))}${circle(632, 191, 6, c('ink'))}</g>`;
  },

  tags([w, h]) {
    const tag = (x, y, turn, hue) => `<g transform="translate(${x} ${y}) rotate(${turn})"><path d="M0 0L24 -26H150V26H24Z" fill="${c(hue)}"/>${circle(26, 0, 7, c('deep'))}</g>`;
    return rect(0, 0, w, h, c('orchid')) + bubble(-60, 44, 250, 168, c('deep'))
      + tag(120, 92, 12, 'yellow') + tag(112, 158, 34, 'teal') + tag(84, 204, 60, 'ink');
  },

  bookmarks([w, h]) {
    return rect(0, 0, w, h, c('peri')) + `<path d="M62 0H190V292L126 236L62 292Z" fill="${c('deep')}"/>`
      + circle(212, 292, 66, c('yellow')) + line('M212 252V292L242 310', c('deep'), 11, 'stroke-linecap="round" stroke-linejoin="round"');
  },

  /** A large thing, held in one hand. */
  phone([w, h]) {
    return rect(0, 0, w, h, c('teal')) + rect(62, 48, 176, 330, c('deep'), 'rx="30"') + rect(74, 60, 152, 306, c('peri'), 'rx="20"')
      + bubble(24, 134, 252, 169, c('yellow')) + dots(24, 134, 252, 169, c('deep'));
  },

  /** One keeps the archive; the rest orbit it. */
  server([w, h]) {
    const clients = [[116, 96, 'rose'], [462, 128, 'yellow'], [404, 338, 'teal']];
    return rect(0, 0, w, h, c('deep')) + [250, 190, 130].map((r) => circle(280, 200, r, 'none', `stroke="${c('lit')}" stroke-width="3"`)).join('')
      + clients.map(([x, y, hue]) => line(`M280 200L${x} ${y}`, c(hue), 5) + bubble(x - 36, y - 26, 72, 48, c(hue))).join('')
      + bubble(196, 138, 168, 113, c('lime')) + dots(196, 138, 168, 113, c('deep'));
  },

  /** Only the changed blocks move. */
  updates([w, h]) {
    const size = 38, fresh = { '1,5': [26, -48], '2,2': [0, 0], '4,3': [0, 0] };
    const cells = times(5, (row) => times(8, (col) => {
      const corner = (row === 0 || row === 4) && (col === 0 || col === 7);
      if (corner) return '';
      const moved = fresh[`${row},${col}`];
      const [dx, dy] = moved ?? [0, 0];
      return rect(50 + col * size + dx, 92 + row * size + dy, size - 4, size - 4, c(moved ? 'yellow' : 'deep'));
    }));
    return rect(0, 0, w, h, c('rose')) + cells + rect(50 + 2 * size, 92 + 5 * size, size - 4, size - 4, c('deep'));
  },
};
