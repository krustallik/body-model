import { describe, expect, it } from "vitest";
import { RESISTANCE } from "@/modules/training/training.constants";
import {
  bodyweightWeighInWindow,
  hasWeighInWithinWindow,
  sessionHasBodyweightSets,
} from "@/modules/training/bodyweight-weigh-in-gate-v1";

describe("bodyweight weigh-in gate v1", () => {
  it("requires a set on a bodyweight exercise, not only a bodyweight exercise in the plan", () => {
    expect(sessionHasBodyweightSets([{ resistanceType: RESISTANCE.BODYWEIGHT, setCount: 0 }])).toBe(false);
    expect(sessionHasBodyweightSets([{ resistanceType: RESISTANCE.BODYWEIGHT, setCount: 3 }])).toBe(true);
    expect(sessionHasBodyweightSets([{ resistanceType: RESISTANCE.EXTERNAL_WEIGHT, setCount: 5 }])).toBe(false);
  });

  it("accepts a weigh-in up to 14 days before or after the session, inclusive", () => {
    expect(hasWeighInWithinWindow("2026-12-15", ["2026-12-01"])).toBe(true);
    expect(hasWeighInWithinWindow("2026-12-15", ["2026-12-29"])).toBe(true);
    expect(hasWeighInWithinWindow("2026-12-15", ["2026-11-30"])).toBe(false);
    expect(hasWeighInWithinWindow("2026-12-15", ["2026-12-30"])).toBe(false);
    expect(hasWeighInWithinWindow("2026-12-15", [])).toBe(false);
  });

  it("builds a query window of 14 days either side of the session date", () => {
    expect(bodyweightWeighInWindow("2026-12-15")).toEqual({ from: "2026-12-01", to: "2026-12-29" });
  });
});
