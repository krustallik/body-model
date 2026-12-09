import { describe, expect, it } from "vitest";
import { noteTrainingSourceChange } from "@/modules/training/training.source-revision";

describe("Training source revision seam", () => {
  it("accepts a diary change hint without side effects or a return value", () => {
    // Durable invalidation now goes through the Training refresh queue; this seam
    // only documents the hint shape and must stay inert for existing call sites.
    expect(noteTrainingSourceChange({
      sessionId: 1, revision: 2, workoutLocalDate: "2026-09-17", reason: "set_mutation",
    })).toBeUndefined();
    expect(noteTrainingSourceChange({
      sessionId: 1, revision: 3, workoutLocalDate: null, reason: "program_change",
    })).toBeUndefined();
  });
});
