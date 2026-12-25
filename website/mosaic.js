// The entrance: the app icon as a mosaic of messages. They drift in once, settle, and part around the pointer.
import { bubblePath, random } from './art/shapes.js';

const ARRIVE_MS = 1900;
/** How far apart the first and last messages set off, as a share of the arrival. */
const STAGGER = 0.45;
const TILE_ASPECT = 1.49;
const TILE_GAP = 1.24;
/** Heights as shares of the bubble's width: how far the star rises above it, and star, bubble and tail together. */
const STAR_RISE = 0.2;
const ICON_HEIGHT = 1.08;
const PUSH_RADIUS = 110;
const PUSH = 46;
const EASE_BACK = 0.14;
const SETTLED_PX = 0.05;
const MAX_PIXEL_RATIO = 2;
/** The wide entrance puts the bubble right of the text; the narrow one puts it above. Matches styles.css. */
const NARROW = '(max-width: 860px)';

/** Mostly the icon's yellow, with the app's other section colours scattered through it. */
const BODY_HUES = ['apricot', 'apricot', 'yellow', 'yellow', 'yellow', 'apricot', 'rose', 'orchid', 'sky', 'teal', 'lime', 'peri'];
const STAR_HUE = 'violet';

export function startMosaic(canvas) {
  const context = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia(NARROW);
  let tiles = [], sprites = new Map(), size = { w: 0, h: 0 }, tile = 0;
  let started = null, frame = 0, pointer = null;

  /** The icon's bubble and star, placed for this entrance. `bubble` is a body box, `star` a centre and radius. */
  function composition() {
    const { w, h } = size;
    const body = Math.min(w * (narrow.matches ? 0.8 : 0.58), h / ICON_HEIGHT);
    const x = narrow.matches ? (w - body) / 2 : w * 0.48;
    const y = (h - body * ICON_HEIGHT) / 2 + body * STAR_RISE;
    return { bubble: [x, y, body, body * (114 / 170)], star: [x + body * 0.8, y - body * 0.03, body * 0.17] };
  }

  function build() {
    const ratio = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
    size = { w: canvas.clientWidth, h: canvas.clientHeight };
    canvas.width = size.w * ratio;
    canvas.height = size.h * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const { bubble: [x, y, w, h], star: [sx, sy, sr] } = composition();
    tile = w / 44;
    const next = random('mosaic');
    const outline = new Path2D(bubblePath(x, y, w, h));
    const inDot = (px, py) => [0.341, 0.529, 0.718].some((at) => Math.hypot(px - (x + w * at), py - (y + h / 2)) < w * 0.072);
    const starReach = (px, py) => {
      const dx = Math.abs(px - sx) / sr, dy = Math.abs(py - sy) / sr;
      const [near, far] = dx < dy ? [dx, dy] : [dy, dx];
      return near / 0.29 + (far - 0.29) / 0.71;
    };
    const stepX = tile * TILE_GAP, stepY = (tile / TILE_ASPECT) * 1.42;
    tiles = [];
    for (let row = 0, py = sy - sr; py < y + h * 1.3; row++, py += stepY) {
      for (let px = x - tile + (row % 2) * stepX * 0.5; px < Math.min(x + w, size.w + tile) + tile; px += stepX) {
        const reach = starReach(px, py);
        const isStar = reach < 1;
        // A clear margin keeps the star apart from the bubble behind it.
        const isBody = !isStar && Math.hypot(px - sx, py - sy) > sr * 0.62 && reach > 1.5
          && context.isPointInPath(outline, px * ratio, py * ratio) && !inDot(px, py);
        if (!isStar && !isBody) continue;
        tiles.push({
          x: px, y: py, dx: 0, dy: 0,
          fromX: size.w + next() * size.w * 0.9, fromY: next() * size.h,
          late: next(),
          hue: isStar ? STAR_HUE : BODY_HUES[Math.floor(next() * next() * BODY_HUES.length)],
        });
      }
    }
    drawSprites(ratio);
  }

  /** One image per colour, so a frame is only image copies. */
  function drawSprites(ratio) {
    const colors = getComputedStyle(canvas);
    const height = tile / TILE_ASPECT, path = new Path2D(bubblePath(0, 0, tile, height));
    sprites = new Map([...new Set([STAR_HUE, ...BODY_HUES])].map((hue) => {
      const sprite = document.createElement('canvas');
      sprite.width = Math.ceil(tile * ratio);
      sprite.height = Math.ceil(height * 1.27 * ratio);
      const ink = sprite.getContext('2d');
      ink.scale(ratio, ratio);
      ink.fillStyle = colors.getPropertyValue(`--${hue}`);
      ink.fill(path);
      return [hue, sprite];
    }));
  }

  function draw(now) {
    frame = 0;
    started ??= now;
    const arrival = still.matches ? 1 : Math.min((now - started) / ARRIVE_MS, 1);
    let moving = arrival < 1;
    context.clearRect(0, 0, size.w, size.h);
    for (const t of tiles) {
      const own = Math.min(Math.max((arrival - t.late * STAGGER) / (1 - STAGGER), 0), 1);
      const eased = 1 - (1 - own) ** 4;
      let toX = 0, toY = 0;
      if (pointer) {
        const ax = t.x - pointer.x, ay = t.y - pointer.y, far = Math.hypot(ax, ay) || 1;
        const push = Math.max(1 - far / PUSH_RADIUS, 0) * PUSH;
        toX = (ax / far) * push;
        toY = (ay / far) * push;
      }
      t.dx += (toX - t.dx) * EASE_BACK;
      t.dy += (toY - t.dy) * EASE_BACK;
      if (Math.abs(toX - t.dx) > SETTLED_PX || Math.abs(toY - t.dy) > SETTLED_PX) moving = true;
      context.drawImage(sprites.get(t.hue), t.fromX + (t.x - t.fromX) * eased + t.dx - tile / 2, t.fromY + (t.y - t.fromY) * eased + t.dy - tile / 3, tile, (tile / TILE_ASPECT) * 1.27);
    }
    if (moving) wake();
  }

  /** Draws only while something moves. */
  const wake = () => { frame ||= requestAnimationFrame(draw); };

  const entrance = canvas.parentElement;
  entrance.addEventListener('pointermove', (event) => {
    if (still.matches || event.pointerType === 'touch') return;
    const box = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
    wake();
  });
  entrance.addEventListener('pointerleave', () => { pointer = null; wake(); });
  new ResizeObserver(() => { build(); wake(); }).observe(canvas);

  return { repaint: () => { build(); wake(); } };
}
