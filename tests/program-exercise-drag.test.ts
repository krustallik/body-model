import { describe, expect, it } from "vitest";
import {
  PROGRAM_AUTOSCROLL_MAX_PX,
  programAutoScrollStep,
  programDropTargetIndex,
  programExerciseRowDragStyle,
  programSwapTranslateY,
  swapProgramExercises,
  type ProgramExerciseDrag,
  type ProgramRowBox,
} from "@/app/training/program-exercise-drag";

const boxes: ProgramRowBox[] = [
  { top: 0, height: 80 },
  { top: 100, height: 120 },
  { top: 240, height: 80 },
];

describe("programDropTargetIndex", () => {
  it("returns the card under the pointer", () => {
    expect(programDropTargetIndex(130, boxes, 0)).toBe(1);
  });

  it("never returns the dragged card as its own target", () => {
    expect(programDropTargetIndex(20, boxes, 0)).toBeNull();
  });

  it("returns null in the gap between cards", () => {
    expect(programDropTargetIndex(90, boxes, 0)).toBeNull();
  });
});

describe("programSwapTranslateY", () => {
  it("moves a card onto the slot of another card", () => {
    expect(programSwapTranslateY(boxes, 2, 0)).toBe(-240);
    expect(programSwapTranslateY(boxes, 0, 2)).toBe(240);
  });
});

describe("swapProgramExercises", () => {
  it("exchanges the two cards and keeps the rest in place", () => {
    expect(swapProgramExercises(["A", "B", "C", "D"], 0, 2)).toEqual(["C", "B", "A", "D"]);
  });

  it("swaps neighbours the same way as the arrow buttons", () => {
    expect(swapProgramExercises(["A", "B"], 1, 0)).toEqual(["B", "A"]);
  });

  it("returns a copy for equal or out-of-range indexes", () => {
    const input = ["A", "B"];
    const same = swapProgramExercises(input, 1, 1);
    const outOfRange = swapProgramExercises(input, 0, 5);
    expect(same).toEqual(["A", "B"]);
    expect(outOfRange).toEqual(["A", "B"]);
    expect(same).not.toBe(input);
    expect(input).toEqual(["A", "B"]);
  });
});

describe("programExerciseRowDragStyle", () => {
  const drag: ProgramExerciseDrag = { fromIndex: 0, dy: 30, overIndex: 2, boxes };

  it("has no style outside a drag", () => {
    expect(programExerciseRowDragStyle(null, 0)).toBeUndefined();
  });

  it("moves the held card with the pointer and keeps it opaque", () => {
    const style = programExerciseRowDragStyle(drag, 0);
    expect(style).toEqual({ position: "relative", zIndex: 3, transform: "translate3d(0, 30px, 0)" });
    expect(style).not.toHaveProperty("opacity");
  });

  it("slides the card under the pointer into the held card's slot", () => {
    expect(programExerciseRowDragStyle(drag, 2)).toEqual({ transform: "translate3d(0, -240px, 0)" });
  });

  it("leaves untouched cards where they are", () => {
    expect(programExerciseRowDragStyle(drag, 1)).toBeUndefined();
  });
});

describe("programAutoScrollStep", () => {
  it("does not scroll while the finger is away from both edges", () => {
    expect(programAutoScrollStep(400, 800)).toBe(0);
  });

  it("scrolls up near the top edge and down near the bottom edge", () => {
    expect(programAutoScrollStep(10, 800)).toBeLessThan(0);
    expect(programAutoScrollStep(790, 800)).toBeGreaterThan(0);
  });

  it("speeds up toward the edge and never exceeds the maximum step", () => {
    const nearEdge = Math.abs(programAutoScrollStep(2, 800));
    const atZoneStart = Math.abs(programAutoScrollStep(70, 800));
    expect(nearEdge).toBeGreaterThan(atZoneStart);
    expect(nearEdge).toBeLessThanOrEqual(PROGRAM_AUTOSCROLL_MAX_PX);
    expect(Math.abs(programAutoScrollStep(-50, 800))).toBe(PROGRAM_AUTOSCROLL_MAX_PX);
  });
});
