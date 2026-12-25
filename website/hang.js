// Splits a room's works into rows of even width, keeping their order, so no work is left alone on the last one.
import { CANVAS } from './art/shapes.js';

/** Total width-to-height ratio a full row aims for: four or five works across a desktop wall, so a room takes two rows. */
const ROW_RATIO = 4.8;

const ratioOf = (shape) => CANVAS[shape][0] / CANVAS[shape][1];

/** @template {{ shape: string }} T @param {T[]} works @returns {T[][]} */
export function hangRows(works) {
  const total = works.reduce((sum, work) => sum + ratioOf(work.shape), 0);
  const count = Math.max(1, Math.round(total / ROW_RATIO));
  const even = total / count;
  /** The split of works from `start` into `rows` rows with the least squared distance from an even row. */
  const split = (start, rows) => {
    if (rows === 0) return start === works.length ? { cost: 0, rows: [] } : null;
    let best = null, width = 0;
    for (let end = start + 1; end <= works.length; end++) {
      width += ratioOf(works[end - 1].shape);
      const rest = split(end, rows - 1);
      const cost = rest && rest.cost + (width - even) ** 2;
      if (rest && (!best || cost < best.cost)) best = { cost, rows: [works.slice(start, end), ...rest.rows] };
    }
    return best;
  };
  return split(0, count)?.rows ?? [];
}
