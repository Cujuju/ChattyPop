import { createEffect, createSignal, For, Index, Show } from 'solid-js';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { blockSource, connection, gapSource, type Block, type Workshop } from '@shared/guidedPattern';
import { catalog, links } from '@shared/patternCatalog';
import { Icon } from '@/ui/icons';
import css from './Flow.module.css';

export function tone(b: Block, i: number) {
  if (b.kind === 'fixed') return i > 0 && i % 2 === 0 ? 'lime' : 'blue';
  if (['list', 'except', 'group', 'reuse'].includes(b.kind)) return 'violet';
  return ['price', 'number', 'money', 'percent'].includes(b.kind) ? 'gold' : 'green';
}

function display(p: Block, gap = false) {
  try {
    if (gap) return connection(p) === 'either' ? '⇄' : gapSource(p);
    const body = blockSource(p);
    return p.repeat === 'optional' ? '(?:' + body + ')?' : body;
  } catch {
    return '…';
  }
}

type Ribbon = { path: string; line: string };
function ribbon(from: DOMRect, to: DOMRect, parent: DOMRect): Ribbon {
  const height = to.top - from.bottom;
  const curve = (a: number, b: number) => 'C' + a + ' ' + height / 2 + ' ' + b + ' ' + height / 2 + ' ' + b + ' ' + height;
  const x = from.left - parent.left,
    y = to.left - parent.left;
  const a = x + from.width,
    b = y + to.width;
  const mid = x + from.width / 2,
    end = y + to.width / 2;
  return {
    path: 'M' + x + ' 0 ' + curve(x, y) + ' L' + b + ' ' + height + ' C' + b + ' ' + height / 2 + ' ' + a + ' ' + height / 2 + ' ' + a + ' 0 Z',
    line: 'M' + mid + ' 0 ' + curve(mid, end),
  };
}

export function Flow(p: {
  s: Workshop;
  index: number;
  hover: number;
  point: (i: number) => void;
  select: (i: number, link?: boolean) => void;
  move: (from: number, to: number) => void;
}) {
  let chart!: HTMLDivElement;
  let drag: number | undefined;
  const [paths, setPaths] = createSignal<Ribbon[]>([]);
  createEffect(() => {
    void p.s.parts;
    const blocks = Array.from(chart.querySelectorAll<HTMLElement>('[data-piece]'));
    const codes = Array.from(chart.querySelectorAll<HTMLElement>('[data-token]'));
    const draw = () =>
      setPaths(blocks.map((b, i) => ribbon(b.getBoundingClientRect(), codes[i]!.getBoundingClientRect(), chart.getBoundingClientRect())));
    const observer = new ResizeObserver(draw);
    for (const target of [chart, ...blocks, ...codes]) observer.observe(target);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div class={css.scroll}>
      <div ref={chart} class={css.chart} onMouseLeave={() => p.point(-1)}>
        <div class={css.lane}>
          <Index each={p.s.parts}>
            {(b, i) => (
              <>
                <Show when={i > 0}>
                  <button
                    type="button"
                    class={css.connector}
                    aria-label={'Edit connection before ' + b().text}
                    title={links[connection(b())][0]}
                    onClick={() => p.select(i, true)}
                  >
                    <Icon name="link" />
                  </button>
                </Show>
                <button
                  type="button"
                  data-piece
                  data-tone={tone(b(), i)}
                  data-current={p.index === i}
                  data-hover={p.hover === i}
                  onMouseEnter={() => p.point(i)}
                  onClick={() => p.select(i)}
                  class={css.piece}
                  title={b().text}
                  draggable
                  onDragStart={(e) => {
                    drag = i;
                    e.dataTransfer?.setData('text/plain', b().text);
                  }}
                  onDragEnd={() => {
                    drag = undefined;
                  }}
                  onDragOver={(e) => {
                    if (drag !== undefined) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag !== undefined) p.move(drag, i);
                    drag = undefined;
                  }}
                >
                  <span>
                    <Icon name={b().kind === 'list' ? 'swap' : b().kind === 'group' ? 'group' : 'text'} /> {catalog[b().kind].label}
                    {b().cap ? ' · ' + b().cap : b().repeat === 'optional' ? ' · optional' : ''}
                  </span>
                  <b>{b().text}</b>
                </button>
              </>
            )}
          </Index>
        </div>
        <svg aria-hidden="true" class={css.ribbons}>
          <For each={paths()}>
            {(d, i) => (
              <g data-tone={p.s.parts[i()] ? tone(p.s.parts[i()]!, i()) : ''} data-current={p.index === i() || p.hover === i()}>
                <path d={d.path} />
                <path d={d.line} />
              </g>
            )}
          </For>
        </svg>
        <div class={css.syntax}>
          /
          <Index each={p.s.parts}>
            {(b, i) => (
              <>
                <Show when={i > 0}>
                  <button
                    type="button"
                    aria-label={'Change spacing before ' + b().text}
                    onClick={() => p.select(i, true)}
                    title={display(b(), true)}
                  >
                    {display(b(), true) || '·'}
                  </button>
                </Show>
                <button
                  type="button"
                  data-token
                  data-tone={tone(b(), i)}
                  data-current={p.index === i}
                  data-hover={p.hover === i}
                  title={display(b())}
                  onMouseEnter={() => p.point(i)}
                  onClick={() => p.select(i)}
                >
                  {display(b())}
                </button>
              </>
            )}
          </Index>
          /{p.s.flags}
        </div>
      </div>
    </div>
  );
}
