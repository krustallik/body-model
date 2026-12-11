import { describe, expect, it, vi } from "vitest";
import {
  NO_DISTANCE_ESTIMATE,
  STEPPER_STEPS_COUNTED_BY_DEVICE,
  estimateWalkingDistanceKm,
  loadDistanceEstimateContext,
  withWalkingDistanceEstimate,
} from "@/modules/days/walking-distance-estimate";

describe("walking distance estimate", () => {
  it("multiplies steps by step length", () => {
    expect(estimateWalkingDistanceKm({ steps: 10_000, stepLengthCm: 80 })).toBe(8);
    expect(estimateWalkingDistanceKm({ steps: 7_321, stepLengthCm: 81.5 })).toBe(5.97);
  });

  it("takes only 80% of device-counted stepper steps out of the day", () => {
    expect(STEPPER_STEPS_COUNTED_BY_DEVICE).toBe(0.8);
    // 10 000 - 0.8 * 2 000 = 8 400 walking steps
    expect(estimateWalkingDistanceKm({ steps: 10_000, stepLengthCm: 80, deviceWornStepperSteps: 2_000 })).toBe(6.72);
    expect(estimateWalkingDistanceKm({ steps: 1_000, stepLengthCm: 80, deviceWornStepperSteps: 5_000 })).toBe(0);
  });

  it("gives no estimate without steps or a step length", () => {
    expect(estimateWalkingDistanceKm({ steps: null, stepLengthCm: 80 })).toBeNull();
    expect(estimateWalkingDistanceKm({ steps: 0, stepLengthCm: 80 })).toBeNull();
    expect(estimateWalkingDistanceKm({ steps: 9_000, stepLengthCm: null })).toBeNull();
    expect(estimateWalkingDistanceKm({ steps: 9_000, stepLengthCm: 0 })).toBeNull();
  });

  const context = { stepLengthCm: 80, deviceWornStepperStepsByDate: new Map([["2026-12-10", 2_000]]) };

  it("fills only a missing distance and marks it as an estimate", () => {
    const missing = { date: "2026-12-10", steps: 10_000, walkingDistanceKm: null };
    expect(withWalkingDistanceEstimate(missing, context)).toEqual({ ...missing, walkingDistanceKm: 6.72, walkingDistanceEstimated: true });
    expect(withWalkingDistanceEstimate({ ...missing, date: "2026-12-09" }, context)).toMatchObject({ walkingDistanceKm: 8, walkingDistanceEstimated: true });
  });

  it("never replaces a measured distance", () => {
    const measured = { date: "2026-12-10", steps: 10_000, walkingDistanceKm: 7.4 };
    expect(withWalkingDistanceEstimate(measured, context)).toBe(measured);
  });

  it("leaves the day alone when nothing can be estimated", () => {
    const day = { date: "2026-12-10", steps: 10_000, walkingDistanceKm: null };
    expect(withWalkingDistanceEstimate(day, NO_DISTANCE_ESTIMATE)).toBe(day);
  });

  it("does not look up stepper sessions while there is no step length", async () => {
    const lookup = vi.fn().mockResolvedValue(new Map([["2026-12-10", 1]]));
    expect(await loadDistanceEstimateContext({ deviceWornStepperStepsByDate: lookup }, { stepLengthCm: null }, ["2026-12-10"]))
      .toBe(NO_DISTANCE_ESTIMATE);
    expect(lookup).not.toHaveBeenCalled();
    const loaded = await loadDistanceEstimateContext({ deviceWornStepperStepsByDate: lookup }, { stepLengthCm: 79 }, ["2026-12-10"]);
    expect(loaded.stepLengthCm).toBe(79);
    expect(loaded.deviceWornStepperStepsByDate.get("2026-12-10")).toBe(1);
  });
});
