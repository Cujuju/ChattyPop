// Pictures by work id. A picture takes its canvas size and returns SVG markup; one file per room.
import { arrange } from './arrange.js';
import { expand } from './expand.js';
import { keep } from './keep.js';
import { notice } from './notice.js';
import { CANVAS } from './shapes.js';
import { understand } from './understand.js';
import { untitled } from './untitled.js';

const PICTURES = { ...keep, ...understand, ...notice, ...arrange, ...expand };

/** The picture for a work as an SVG document; decorative, since its label says what it stands for. */
export function picture(id, shape) {
  const size = CANVAS[shape];
  const markup = PICTURES[id]?.(size) ?? untitled(id, size);
  return `<svg viewBox="0 0 ${size[0]} ${size[1]}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${markup}</svg>`;
}
