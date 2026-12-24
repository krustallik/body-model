import { describe, expect, it } from "vitest";
import {
  calibratePersonalizationV2,
  type CalibrationReplay,
} from "@/model/personalization-calibration-v2";

const KCAL_PER_KG = 7_700;
const BASE_ACTIVITY = 500;
const defaults = { personalOffsetKcalPerDay: 0, activityCalibration: 1 };
const weightFilter = { processNoiseVarianceKg2PerDay: 0.01, measurementNoiseVarianceKg2: 0.25 };
const date = (index: number) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const activityOn = (index: number) => BASE_ACTIVITY + 400 * Math.sin(index * 1.7);
/** Deterministic noise with a standard deviation near 0.3 kg. */
const noise = (index: number) => 0.42 * Math.sin(index * 12.9898 + 4);

/** Weight follows energy balance; the person burns `truth` more than the standard formulas. */
function person(input: {
  days: number;
  truth?: typeof defaults;
  /** Weight above the lasting level that disappears after the first days (water). */
  initialWaterKg?: number;
  missing?: readonly number[];
}): CalibrationReplay {
  const truth = input.truth ?? defaults;
  const missing = new Set(input.missing ?? []);
  const change = (index: number, p: typeof defaults) => (
    (Math.sin(index) * 300 - (p.activityCalibration - 1) * activityOn(index) - p.personalOffsetKcalPerDay) / KCAL_PER_KG
  );
  let weight = 90;
  const measured = Array.from({ length: input.days }, (_, index) => {
    const morning = weight + noise(index) + (input.initialWaterKg ?? 0) * Math.max(0, 1 - index / 4);
    weight += change(index, truth);
    return morning;
  });
  return (parameters) => measured.flatMap((measuredWeightKg, index) => (missing.has(index) ? [] : [{
    date: date(index), measuredWeightKg, weightChangeKg: change(index, parameters), activityKcalPerDay: activityOn(index),
  }]));
}

const calibrate = (replay: CalibrationReplay) => calibratePersonalizationV2({
  replay, weightFilter, defaultParameters: defaults,
});

describe("personalization calibration v2", () => {
  it("keeps the standard formulas when the person matches them", () => {
    const result = calibrate(person({ days: 100 }));
    expect(result.status).toBe("defaults-retained");
    expect(result.parameters).toEqual(defaults);
    expect(result.diagnostics.warnings).toContain("validation-improvement-too-small");
  });

  it("does not turn water lost in the first days into a calorie offset", () => {
    const result = calibrate(person({ days: 100, initialWaterKg: 3 }));
    expect(result.parameters).toEqual(defaults);
    expect(Math.abs(result.diagnostics.attemptedOffsetPersonalOffsetKcalPerDay!)).toBeLessThan(75);
    expect(result.diagnostics.parameterAtBound).toEqual([]);
  });

  it("finds a real difference and forecasts held-out days better than the standard formulas", () => {
    const result = calibrate(person({
      days: 100, initialWaterKg: 3, truth: { personalOffsetKcalPerDay: 300, activityCalibration: 1 },
    }));
    expect(["offset-only", "fully-calibrated"]).toContain(result.status);
    expect(result.diagnostics.validationNis!).toBeLessThan(result.diagnostics.defaultValidationNis!);
    const burned = result.parameters.personalOffsetKcalPerDay
      + (result.parameters.activityCalibration - 1) * BASE_ACTIVITY;
    expect(burned).toBeGreaterThan(225);
    expect(burned).toBeLessThan(350);
  });

  it("uses the days on both sides of an unknown interval", () => {
    const missing = Array.from({ length: 10 }, (_, index) => 45 + index);
    const result = calibrate(person({
      days: 100, missing, truth: { personalOffsetKcalPerDay: 300, activityCalibration: 1 },
    }));
    expect(result.diagnostics.historyDays).toBe(90);
    expect(result.diagnostics.observationCount).toBe(90);
    expect(result.diagnostics.personalizationAccepted).toBe(true);
  });

  it("does not attempt a fit on a short history", () => {
    const result = calibrate(person({ days: 19 }));
    expect(result.status).toBe("insufficient-history");
    expect(result.diagnostics.attemptedOffsetPersonalOffsetKcalPerDay).toBeNull();
    expect(calibrate(() => []).status).toBe("insufficient-history");
  });

  it("does not fit an activity scale when activity barely changes", () => {
    const steady = person({ days: 80 });
    const result = calibrate((parameters) => steady(parameters).map((day) => ({ ...day, activityKcalPerDay: 500 })));
    expect(result.diagnostics.twoParameterIdentifiability).toBe("insufficient-variation");
    expect(result.diagnostics.attemptedFullPersonalOffsetKcalPerDay).toBeNull();
  });
});
