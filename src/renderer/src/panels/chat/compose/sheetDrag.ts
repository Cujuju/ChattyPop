// The phone's picker sheets (reaction, emoji): a handle drags the sheet down; let go far enough and it closes, else it eases back.
import { createSignal, type Accessor } from 'solid-js';
import { dismisses, pullDown } from '@/ui/dragDismiss';

export interface SheetDrag {
  /** How far the sheet is pulled down, in px; 0 at rest. */
  pull: Accessor<number>;
  /** Pointer handlers for the sheet's handle. */
  handle: {
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: (e: PointerEvent) => void;
    onPointerCancel: (e: PointerEvent) => void;
  };
}

export function createSheetDrag(close: () => void): SheetDrag {
  const [pull, setPull] = createSignal(0);
  let dragFrom: number | null = null;
  const release = (e: PointerEvent): void => {
    if (dragFrom === null) return;
    dragFrom = null;
    const pulled = pull();
    setPull(0);
    if (dismisses(pulled, e.type === 'pointerup')) close();
  };
  return {
    pull,
    handle: {
      onPointerDown: (e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        dragFrom = e.clientY;
      },
      onPointerMove: (e) => {
        if (dragFrom !== null) setPull(pullDown(e.clientY - dragFrom));
      },
      onPointerUp: release,
      onPointerCancel: release,
    },
  };
}
