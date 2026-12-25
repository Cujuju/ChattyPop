// Splits a room's works into rows of even width, keeping their order, so no work is left alone on the last one.
// A wide work has a row to itself.
import { CANVAS } from './art/shapes.js';

/** Total width-to-height ratio a full row aims for: three or four works across a desktop wall. */
const ROW_RATIO = 3.6;

const ratioOf = (shape) => CANVAS[shape][0] / CANVAS[shape][1];

/** @template {{ shape: string }} T @param {T[]} works @returns {T[][]} */
export function hangRows(works) {
  const wide = works.findIndex((work) => work.shape === 'wide');
  if (wide < 0) return evenRows(works);
  return [...evenRows(works.slice(0, wide)), [works[wide]], ...hangRows(works.slice(wide + 1))];
}

function evenRows(works) {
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
