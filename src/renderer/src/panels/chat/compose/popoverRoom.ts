// The room a composer popover has above the box: from its bottom up to what shows of the view, as the box grows.
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { onMount } from 'solid-js';

/** The nearest ancestor that clips `el`: its top is the highest a popover shows. */
function clippingAncestor(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') return p;
  return null;
}

/** A ref: keeps `--popover-room` on an upward popover, its bottom to the visible top, as the box, view or list resize. */
export const fitAbove = (el: HTMLElement): void => onMount(() => watchRoom(el));

function watchRoom(el: HTMLElement): void {
  const clip = clippingAncestor(el);
  const fit = (): void => {
    const top = Math.max(0, clip?.getBoundingClientRect().top ?? 0);
    el.style.setProperty('--popover-room', `${el.getBoundingClientRect().bottom - top}px`);
  };
  const resized = new ResizeObserver(fit);
  for (const watched of [el, el.offsetParent, clip]) if (watched) resized.observe(watched);
  window.addEventListener('resize', fit);
  onCleanup(() => {
    resized.disconnect();
    window.removeEventListener('resize', fit);
  });
  fit();
}
