import { describe, expect, it } from "vitest";
import { recommendWorkCategory, recommendWorkCategoryDetailed, type WorkCategoryAnswers } from "@/modules/work-intervals/work-category-recommendation";

const stationary: WorkCategoryAnswers = {
  movement: "stationary",
  posture: "stable",
  effort: "low",
  handling: "none-or-occasional-light",
};

describe("work category recommendation", () => {
  it.each([
    [stationary, "standingLight"],
    [{ ...stationary, effort: "repeated-light", handling: "frequent-light" }, "manualLight"],
    [{ ...stationary, movement: "continuous", posture: "active-varied", effort: "repeated-light" }, "standingLightModerate"],
    [{ movement: "some-walking", posture: "reaching-bending", effort: "repeated-demanding", handling: "repeated-moderate" }, "manualModerate"],
  ] as const)("keeps the clear patterns on their category", (answers, expected) => {
    expect(recommendWorkCategory(answers)).toBe(expected);
  });

  it.each([
    [{ ...stationary, movement: "some-walking" }, "standingLight"],
    [{ ...stationary, effort: "repeated-demanding" }, "standingLightModerate"],
    [{ ...stationary, handling: "repeated-moderate" }, "standingLightModerate"],
    [{ ...stationary, effort: "repeated-light", handling: "repeated-moderate" }, "standingLightModerate"],
    [{ ...stationary, movement: "continuous", posture: "active-varied", handling: "frequent-light" }, "standingLightModerate"],
    [{ ...stationary, posture: "active-varied", effort: "repeated-demanding", handling: "repeated-moderate" }, "manualModerate"],
  ] as const)("always gives the closest category for mixed answers", (answers, expected) => {
    expect(recommendWorkCategory(answers)).toBe(expected);
  });

  it("uses only the answered questions when some are unsure", () => {
    expect(recommendWorkCategoryDetailed({ ...stationary, movement: "unsure" })).toEqual({ category: "standingLight", answered: 3, complete: false });
    expect(recommendWorkCategoryDetailed({ movement: "unsure", posture: "unsure", effort: "repeated-demanding", handling: "repeated-moderate" }))
      .toEqual({ category: "manualModerate", answered: 2, complete: false });
    expect(recommendWorkCategoryDetailed({ movement: "continuous", posture: "active-varied", effort: "unsure", handling: "unsure" }).category)
      .toBe("standingLightModerate");
  });

  it("never refuses, even when every answer is unsure", () => {
    const result = recommendWorkCategoryDetailed({ movement: "unsure", posture: "unsure", effort: "unsure", handling: "unsure" });
    expect(result).toEqual({ category: "manualLight", answered: 0, complete: false });
  });

  it("never lowers the category when an answer gets more demanding", () => {
    const order = ["standingLight", "manualLight", "standingLightModerate", "manualModerate"];
    const movements = ["stationary", "some-walking", "continuous"] as const;
    const postures = ["stable", "reaching-bending", "active-varied"] as const;
    const efforts = ["low", "repeated-light", "repeated-demanding"] as const;
    const loads = ["none-or-occasional-light", "frequent-light", "repeated-moderate"] as const;
    const rank = (a: WorkCategoryAnswers) => order.indexOf(recommendWorkCategory(a));
    for (const [mi, movement] of movements.entries()) for (const [pi, posture] of postures.entries())
      for (const [ei, effort] of efforts.entries()) for (const [hi, handling] of loads.entries()) {
        const base = rank({ movement, posture, effort, handling });
        if (mi < 2) expect(rank({ movement: movements[mi + 1], posture, effort, handling })).toBeGreaterThanOrEqual(base);
        if (pi < 2) expect(rank({ movement, posture: postures[pi + 1], effort, handling })).toBeGreaterThanOrEqual(base);
        if (ei < 2) expect(rank({ movement, posture, effort: efforts[ei + 1], handling })).toBeGreaterThanOrEqual(base);
        if (hi < 2) expect(rank({ movement, posture, effort, handling: loads[hi + 1] })).toBeGreaterThanOrEqual(base);
      }
  });
});
