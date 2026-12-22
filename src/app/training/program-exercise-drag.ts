import type { CSSProperties } from "react";

/**
 * Vertical extent of one exercise card at the start of a drag, in document coordinates
 * (viewport top plus window scroll), so the boxes stay valid while the page auto-scrolls.
 */
export type ProgramRowBox = { top: number; height: number };

export type ProgramExerciseDrag = {
  fromIndex: number;
  /** Pointer movement since the press in document px. The dragged card follows it. */
  dy: number;
  /** Card under the pointer that a release would swap with, or null. */
  overIndex: number | null;
  /** Row boxes measured when the press started, in document coordinates. */
  boxes: readonly ProgramRowBox[];
};

/** Pointer travel that turns a mouse press into a drag, so ordinary clicks stay clicks. */
export const PROGRAM_DRAG_START_PX = 4;

/** Finger travel before a touch press counts as a scroll, so swiping past a card still scrolls. */
export const PROGRAM_TOUCH_SCROLL_CANCEL_PX = 10;

/** Hold time that lifts a card with a finger. Shorter presses stay taps or scrolls. */
export const PROGRAM_TOUCH_LIFT_MS = 260;

/** Distance from the top or bottom of the viewport where a dragged card starts scrolling the page. */
export const PROGRAM_EDGE_ZONE_PX = 72;

/** Fastest auto-scroll step per frame, reached at the very edge of the viewport. */
export const PROGRAM_AUTOSCROLL_MAX_PX = 10;

/** Card under the pointer; the dragged card never counts as its own target. */
export function programDropTargetIndex(pointerY: number, boxes: readonly ProgramRowBox[], fromIndex: number): number | null {
  for (let index = 0; index < boxes.length; index += 1) {
    if (index === fromIndex) continue;
    const box = boxes[index]!;
    if (pointerY >= box.top && pointerY <= box.top + box.height) return index;
  }
  return null;
}

/**
 * Page scroll step while a dragged finger rests near the viewport edge: negative scrolls up,
 * positive scrolls down, 0 means no scroll. The step grows toward the edge.
 */
export function programAutoScrollStep(pointerViewportY: number, viewportHeight: number): number {
  const edge = PROGRAM_EDGE_ZONE_PX;
  if (pointerViewportY < edge) {
    const ratio = Math.min(1, (edge - pointerViewportY) / edge);
    return -Math.max(1, Math.round(ratio * PROGRAM_AUTOSCROLL_MAX_PX));
  }
  if (pointerViewportY > viewportHeight - edge) {
    const ratio = Math.min(1, (pointerViewportY - (viewportHeight - edge)) / edge);
    return Math.max(1, Math.round(ratio * PROGRAM_AUTOSCROLL_MAX_PX));
  }
  return 0;
}

/** Offset that moves `rowIndex` onto the top edge of `slotIndex`. */
export function programSwapTranslateY(boxes: readonly ProgramRowBox[], rowIndex: number, slotIndex: number): number {
  return boxes[slotIndex]!.top - boxes[rowIndex]!.top;
}

/**
 * Moves one card from `fromIndex` to `toIndex`, shifting every card in between by one slot
 * (instead of swapping only the two endpoints). Out-of-range or equal indexes return a copy.
 */
export function moveProgramExercise<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  const next = items.slice();
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= next.length || toIndex >= next.length) {
    return next;
  }
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

/** Backwards-compatible alias that performs shift/insert reorder. */
export const swapProgramExercises = moveProgramExercise;

/**
 * Inline style for one card while a drag is active. The dragged card follows the pointer at full
 * opacity; every card between `fromIndex` and `overIndex` slides by one slot to preview the shift.
 */
export function programExerciseRowDragStyle(drag: ProgramExerciseDrag | null, index: number): CSSProperties | undefined {
  if (!drag) return undefined;
  if (index === drag.fromIndex) {
    return { position: "relative", zIndex: 3, transform: `translate3d(0, ${drag.dy}px, 0)` };
  }
  if (drag.overIndex === null || drag.overIndex === drag.fromIndex) return undefined;
  if (drag.fromIndex < drag.overIndex && index > drag.fromIndex && index <= drag.overIndex) {
    // Dragging downward: cards in (fromIndex, overIndex] shift up by one slot.
    return { transform: `translate3d(0, ${programSwapTranslateY(drag.boxes, index, index - 1)}px, 0)` };
  }
  if (drag.fromIndex > drag.overIndex && index >= drag.overIndex && index < drag.fromIndex) {
    // Dragging upward: cards in [overIndex, fromIndex) shift down by one slot.
    return { transform: `translate3d(0, ${programSwapTranslateY(drag.boxes, index, index + 1)}px, 0)` };
  }
  return undefined;
}
