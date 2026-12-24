// The one shape every work is made from: the speech bubble of the app icon, with its dots and its star.
// Colours are CSS variables set by the wall (gallery.js), so a repaint reaches the art.

/** Canvas size per shape, in the units each picture draws in. */
export const CANVAS = {
  wide: [1200, 460],
  landscape: [560, 400],
  square: [400, 400],
  portrait: [300, 400],
};

export const c = (name) => `var(--${name})`;
export const HUES = ['violet', 'teal', 'rose', 'sky', 'peri', 'apricot', 'orchid', 'lime', 'yellow'];

/** Icon proportions: a 170 × 114 body, 26 corners, and a 30-deep tail from x 36 to 74. */
const CORNER = 26 / 114;
const TAIL_TIP = 36 / 170;
const TAIL_END = 74 / 170;
const TAIL_DEPTH = 30 / 114;

/** A bubble's outline; (x, y, w, h) is its body, and the tail hangs below. */
export function bubblePath(x, y, w, h) {
  const r = Math.min(h * CORNER, w * TAIL_TIP);
  const right = x + w, foot = y + h;
  return `M${x + r} ${y}H${right - r}A${r} ${r} 0 0 1 ${right} ${y + r}V${foot - r}A${r} ${r} 0 0 1 ${right - r} ${foot}`
    + `H${x + w * TAIL_END}L${x + w * TAIL_TIP} ${foot + h * TAIL_DEPTH}V${foot}H${x + r}A${r} ${r} 0 0 1 ${x} ${foot - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
}

/** `flip` hangs the tail on the right. */
export const bubble = (x, y, w, h, fill, { flip = false, attrs = '' } = {}) =>
  `<path d="${bubblePath(x, y, w, h)}" fill="${fill}" ${flip ? `transform="translate(${2 * x + w} 0) scale(-1 1)"` : ''} ${attrs}/>`;

/** The icon's three dots, for a bubble body of the same box. */
export const dots = (x, y, w, h, fill) =>
  [0.341, 0.529, 0.718].map((at) => circle(x + w * at, y + h / 2, w * 0.065, fill)).join('');

export const circle = (cx, cy, r, fill, attrs = '') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${attrs}/>`;
export const rect = (x, y, w, h, fill, attrs = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${attrs}/>`;
export const line = (d, stroke, width, attrs = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" ${attrs}/>`;

export function star(cx, cy, r, fill) {
  const long = r * 0.71, short = r * 0.29;
  return `<path d="M${cx} ${cy - r}l${short} ${long} ${long} ${short} ${-long} ${short} ${-short} ${long} ${-short} ${-long} ${-long} ${-short} ${long} ${-short}z" fill="${fill}"/>`;
}

export const times = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('');

/** Seeded numbers in [0, 1), so a picture is the same on every visit. */
export function random(seed) {
  let s = [...String(seed)].reduce((sum, ch) => (Math.imul(sum, 31) + ch.charCodeAt(0)) | 0, 7);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
