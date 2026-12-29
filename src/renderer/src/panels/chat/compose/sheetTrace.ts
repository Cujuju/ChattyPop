// Diagnostics for the expression sheet's slow emoji (#42), off by default. Do not remove without the owner's direct permission.
// One line per opening goes to the desktop's diagnostics log (the companion's timing path).
import { inCompanion } from '@/state/ui';

const PAGE = crypto.randomUUID();
const NAME_MAX = 64;
const SAMPLE_MS = 250;
const LIMIT_MS = 8000;
let seq = 0;

function trace(text: string): void {
  const name = `cp:t:${String(seq++).padStart(3, '0')}:${text}`.slice(0, NAME_MAX);
  const entry = { name, entryType: 'mark', startTime: performance.now(), duration: 0 };
  void fetch('/timings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ page: PAGE, timeOrigin: performance.timeOrigin, dropped: 0, entries: [entry] }),
  }).catch(() => undefined);
}

const SCROLL_SAMPLE_MS = 500;
const SCROLL_QUIET_MS = 4000;
const SCROLL_MARKS_MAX = 40;
const median = (values: number[]): number => Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0);

/**
 * While the emoji list scrolls, and until SCROLL_QUIET_MS after: every SCROLL_SAMPLE_MS, `c` cells in view, `ok` of
 * them with their image loaded, `w` still waiting for it, `held` grids in view not yet whole; and of the emoji images
 * the page finished fetching since the last line, `n` how many, `d` their median time from asked to received, `m` the
 * longest (ms).
 */
function traceScroll(root: HTMLElement): void {
  // `fetched`: over the network, each one's time; `hits`: answered from the phone's own cache (nothing transferred).
  const fetched: number[] = [];
  let hits = 0;
  const resources = new PerformanceObserver((entries) => {
    for (const e of entries.getEntries() as PerformanceResourceTiming[]) {
      if (!e.name.includes('emoji/')) continue;
      if (e.transferSize === 0) hits++;
      else fetched.push(e.duration);
    }
  });
  resources.observe({ type: 'resource', buffered: false });
  let running = false;
  let lastScroll = 0;
  let marks = 0;
  const onScroll = (e: Event): void => {
    lastScroll = performance.now();
    const list = e.target;
    if (running || !(list instanceof HTMLElement) || list.scrollHeight <= list.clientHeight) return;
    running = true;
    const t0 = lastScroll;
    const sample = (): void => {
      if (!root.isConnected) return resources.disconnect();
      const view = list.getBoundingClientRect();
      const inView = (el: Element): boolean => {
        const r = el.getBoundingClientRect();
        return r.bottom > view.top && r.top < view.bottom && r.height > 0;
      };
      const cells = [...list.querySelectorAll('button[title]')].filter(inView);
      const images = cells.map((c) => c.querySelector('img')).filter((img): img is HTMLImageElement => img !== null);
      const ok = images.filter((img) => img.complete && img.naturalWidth > 0).length;
      const held = [...list.querySelectorAll('[data-held="true"]')].filter(inView).length;
      const got = fetched.splice(0);
      const hit = hits;
      hits = 0;
      if (marks++ < SCROLL_MARKS_MAX)
        trace(`s t=${Math.round(performance.now() - t0)} c=${cells.length} ok=${ok} w=${images.length - ok} h=${held} hit=${hit} n=${got.length} d=${median(got)} m=${Math.round(Math.max(0, ...got))}`);
      if (performance.now() - lastScroll < SCROLL_QUIET_MS) return void setTimeout(sample, SCROLL_SAMPLE_MS);
      running = false;
    };
    setTimeout(sample, SCROLL_SAMPLE_MS);
  };
  root.addEventListener('scroll', onScroll, { capture: true, passive: true });
}

const TAP_CLICK_WAIT_MS = 500;
const tapTraced = new WeakSet<Element>();

/**
 * Each tap on a composer button: `click` whether its click came, `act` what had focus as the finger lifted, `p` whether
 * the sheet was open, `held` grids still unbuilt then.
 */
function traceTaps(composer: HTMLElement): void {
  if (tapTraced.has(composer)) return;
  tapTraced.add(composer);
  let clicked = false;
  composer.addEventListener('click', () => void (clicked = true), { capture: true });
  composer.addEventListener(
    'touchend',
    (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('button[aria-pressed]')) return;
      clicked = false;
      const act = document.activeElement?.tagName ?? '-';
      const open = Number(!!composer.querySelector('[role="dialog"]'));
      const held = document.querySelectorAll('[data-held="true"]').length;
      setTimeout(() => trace(`tap click=${Number(clicked)} act=${act} p=${open} held=${held}`), TAP_CLICK_WAIT_MS);
    },
    { capture: true, passive: true },
  );
}

const YIELD_TRACE_MS = 1200;
const YIELD_MARKS_MAX = 40;

/**
 * Emoji to keyboard: from the message field's focus while the sheet is open, one line each time the field moves or the
 * app announces a keyboard height. `y` the field's top, `in` the inset shown, `pub` the one announced, `sp` the room
 * under the box, `p` whether the sheet is still open.
 */
function traceYield(sheet: HTMLElement): void {
  const composer = sheet.parentElement;
  if (!composer) return;
  traceTaps(composer);
  const html = document.documentElement;
  const inset = '--cp-keyboard-inset';
  const onFocus = (e: FocusEvent): void => {
    const field = e.target;
    if (!(field instanceof HTMLTextAreaElement)) return;
    composer.removeEventListener('focusin', onFocus);
    if (!sheet.isConnected) return;
    const view = composer.closest('[data-sheet-held]') ?? composer;
    // The log: the view's element that scrolls. `v` its height, `b` how far it is from its bottom.
    const log = [...view.querySelectorAll('div')].find((el) => getComputedStyle(el).overflowY === 'auto' && !composer.contains(el));
    const t0 = performance.now();
    let last = '';
    let marks = 0;
    const tick = (now: number): void => {
      const y = Math.round(field.getBoundingClientRect().top * 2) / 2;
      const v = log ? log.clientHeight : -1;
      const b = log ? Math.round(log.scrollHeight - log.scrollTop - log.clientHeight) : -1;
      const state = `y=${y} v=${v} b=${b}`;
      if (state !== last && marks++ < YIELD_MARKS_MAX) {
        last = state;
        const shown = Math.round(parseFloat(getComputedStyle(html).getPropertyValue(inset)) || 0);
        trace(`y t=${Math.round(now - t0)} ${state} in=${shown} sp=${Math.round(parseFloat(getComputedStyle(view).paddingBottom) || 0)}`);
      }
      if (now - t0 < YIELD_TRACE_MS) return void requestAnimationFrame(tick);
      trace(`y end h=${html.style.getPropertyValue('--cp-keyboard-h')} dur=${html.style.getPropertyValue('--cp-keyboard-duration')}`);
    };
    requestAnimationFrame(tick);
  };
  composer.addEventListener('focusin', onFocus);
}

/**
 * After the opening settles, until LIMIT_MS from the mount: `rm` emoji cells removed (a list rebuilt), `at` when the
 * first was, `add` cells added (built between paints), `gap` the longest stall between two frames, `img` images in all.
 */
function traceLate(root: HTMLElement, t0: number): void {
  let removed = 0;
  let added = 0;
  let firstRemoved = -1;
  let gap = 0;
  let last = performance.now();
  const cellsIn = (nodes: NodeList): number =>
    [...nodes].reduce((n, node) => n + (node instanceof HTMLElement ? Number(node.matches('button[title]')) + node.querySelectorAll('button[title]').length : 0), 0);
  const changes = new MutationObserver((records) => {
    for (const r of records) {
      const gone = cellsIn(r.removedNodes);
      if (gone && firstRemoved < 0) firstRemoved = Math.round(performance.now() - t0);
      removed += gone;
      added += cellsIn(r.addedNodes);
    }
  });
  changes.observe(root, { childList: true, subtree: true });
  const tick = (now: number): void => {
    gap = Math.max(gap, Math.round(now - last));
    last = now;
    if (root.isConnected && now - t0 < LIMIT_MS) return void requestAnimationFrame(tick);
    changes.disconnect();
    trace(`late rm=${removed} at=${firstRemoved} add=${added} gap=${gap} img=${root.querySelectorAll('img').length}`);
  };
  requestAnimationFrame(tick);
}

/**
 * From the sheet's mount, in ms: `cells` when its first emoji cell exists, `done` when every image in view has loaded
 * (`vis` of them), `gap` the longest stall between two frames, `scr` scroll events meanwhile. Ends when all in view
 * have loaded, the sheet closes, or LIMIT_MS passes.
 */
export function traceOpen(root: HTMLElement): void {
  if (!inCompanion) return;
  traceYield(root);
  traceScroll(root);
  const t0 = performance.now();
  const since = (now: number): number => Math.round(now - t0);
  let last = t0;
  let nextSample = t0;
  let gap = 0;
  let cells = -1;
  let visible = 0;
  let scrolls = 0;
  const onScroll = (): void => void scrolls++;
  root.addEventListener('scroll', onScroll, { capture: true, passive: true });
  const finish = (done: number, why: string): void => {
    root.removeEventListener('scroll', onScroll, { capture: true });
    trace(`open cells=${cells} vis=${visible} done=${done} gap=${gap} img=${root.querySelectorAll('img').length} ${why}`);
    if (why === 'ok') traceLate(root, t0);
  };
  const tick = (now: number): void => {
    gap = Math.max(gap, Math.round(now - last));
    last = now;
    if (!root.isConnected) return finish(-1, 'closed');
    if (now >= nextSample) {
      nextSample = now + SAMPLE_MS;
      if (cells < 0 && root.querySelector('button[title^=":"]')) cells = since(now);
      const box = root.getBoundingClientRect();
      const inView = [...root.querySelectorAll('img')].filter((img) => {
        const r = img.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom && r.width > 0;
      });
      visible = inView.length;
      if (cells >= 0 && inView.every((img) => img.complete && img.naturalWidth > 0)) return finish(since(now), 'ok');
    }
    if (now - t0 > LIMIT_MS) return finish(-1, 'limit');
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
