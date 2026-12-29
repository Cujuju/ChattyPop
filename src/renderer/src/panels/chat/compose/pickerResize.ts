// The desktop expression picker's resize: it hangs from the box's right end, so it grows up and to the left.
import { createSignal, type JSX } from 'solid-js';
import { createSetting } from '@plugin-sdk/renderer/settings';
import { SETTINGS_KEYS, normalizePickerSize, type PickerSize } from '@shared/settings';

/** Its free edges and their corner; the bottom and right stay on the box. */
export const PICKER_GRIPS = ['n', 'w', 'nw'] as const;
export type PickerGrip = (typeof PICKER_GRIPS)[number];

/** Read by Picker.module.css in place of the theme's size; the stylesheet keeps it within the room there. */
const WIDTH_PROPERTY = '--picker-size-w';
const HEIGHT_PROPERTY = '--picker-size-h';

const [savedSize, saveSize] = createSetting<PickerSize | null>(SETTINGS_KEYS.expressionPickerSize, null, normalizePickerSize);

/**
 * The picker's size as inline custom properties (the saved size, or the one being dragged), and a grip's pointerdown
 * handler. A drag follows the pointer from where it started; on release the size it shows is saved.
 */
export function createPickerResize(root: () => HTMLElement) {
  const [dragged, setDragged] = createSignal<PickerSize | null>(null);
  const style = (): JSX.CSSProperties | undefined => {
    const size = dragged() ?? savedSize();
    return size ? { [WIDTH_PROPERTY]: `${size.width}px`, [HEIGHT_PROPERTY]: `${size.height}px` } : undefined;
  };
  const startResize = (edge: PickerGrip, e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    const el = root();
    const start = el.getBoundingClientRect();
    grip.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent): void => {
      setDragged({
        width: edge.includes('w') ? start.width + e.clientX - m.clientX : start.width,
        height: edge.includes('n') ? start.height + e.clientY - m.clientY : start.height,
      });
    };
    const end = (): void => {
      grip.removeEventListener('pointermove', move);
      // What shows, within the stylesheet's bounds, not where the pointer went past them.
      const shown = el.getBoundingClientRect();
      if (dragged()) void saveSize({ width: shown.width, height: shown.height });
      setDragged(null);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', end, { once: true });
  };
  return { style, startResize };
}
