import { HUES, bubble, c, random, rect, star, times } from './shapes.js';

/** For a work with no picture of its own: a composition seeded by its id. */
export function untitled(id, [w, h]) {
  const next = random(id), at = Math.floor(next() * HUES.length);
  const hue = (i) => c(HUES[(at + i * 2) % HUES.length]);
  return rect(0, 0, w, h, hue(0)) + times(4, (i) => {
    const size = h * (0.62 - i * 0.12);
    return bubble(next() * w - size * 0.5, next() * h - size * 0.3, size * 1.49, size, i % 2 ? hue(i) : c('deep'), { flip: next() > 0.5 });
  }) + star(w * (0.2 + next() * 0.6), h * 0.25, h * 0.09, c('ink'));
}
