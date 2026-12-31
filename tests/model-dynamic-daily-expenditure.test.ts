import { describe, expect, it } from "vitest";
import { calculateWalkingActivity } from "@/model/activity/walking";
import { calculateOccupationalActivity } from "@/model/occupational-activity";
import type { BodyCompositionState } from "@/model/body-composition/state";
import {
  calculateDynamicDailyExpenditure,
  type DynamicDailyExpenditureInput,
} from "@/model/dynamic-daily-expenditure";
import { createDynamicRmrParameters } from "@/model/dynamic-rmr";

const INITIAL_FAT_KG = 20;
const INITIAL_LEAN_KG = 40;
const INITIAL_RMR = 1_600;

const rmrParameters = createDynamicRmrParameters({
  initialRmrKcalPerDay: INITIAL_RMR,
  initialFatMassKg: INITIAL_FAT_KG,
  initialLeanTissueKg: INITIAL_LEAN_KG,
});

const bodyComposition: BodyCompositionState = {
  fatMassKg: INITIAL_FAT_KG,
  leanTissueKg: INITIAL_LEAN_KG,
  glycogenKg: 0.5,
  baselineExtracellularFluidLiters: 15,
  extracellularFluidDeviationLiters: 0,
};

const completeInput: DynamicDailyExpenditureInput = {
  bodyComposition,
  rmrParameters,
  macros: { proteinG: 150, carbsG: 200, fatG: 70 },
  outsideWorkWalking: { distanceKm: 5, averageSpeedKmh: 5 },
  strength: { durationMinutes: 60 },
  occupational: { category: "standingLightModerate", durationHours: 4 },
  adaptiveThermogenesisKcalPerDay: -40,
};

const calculate = (override: Partial<DynamicDailyExpenditureInput> = {}) => (
  calculateDynamicDailyExpenditure({ ...completeInput, ...override })
);

describe("one-day dynamic expenditure composition", () => {
  it("matches the manually verified full-day golden example", () => {
    const result = calculate();
    // BW = 20 F + 40 L + .5 G + 1.35 glycogen water + 15 ECF = 76.85 kg.
    expect(result.currentPredictedWeightKg).toBeCloseTo(76.85, 12);
    expect(result.dynamicRmrKcalPerDay).toBe(1_600);
    // TEF = 150*4*.25 + 200*4*.075 + 70*9*.02 = 222.6 kcal.
    expect(result.tefKcalPerDay).toBeCloseTo(222.6, 12);
    // All net MET costs subtract current RMR/24 for their respective duration.
    expect(result.outsideWorkWalkingActivityKcalPerDay).toBeCloseTo(225.36333333333334, 12);
    expect(result.strengthActivityKcalPerDay).toBeCloseTo(202.30833333333334, 12);
    expect(result.occupationalActivityKcalPerDay).toBeCloseTo(747.7533333333333, 12);
    expect(result.activityKcalPerDay).toBeCloseTo(1_175.425, 12);
    expect(result.adaptiveThermogenesisKcalPerDay).toBe(-40);
    expect(result.modelTdeeBeforePersonalizationKcalPerDay).toBeCloseTo(2_958.025, 12);
  });

  it("applies the second walking table to walking both outside and at work", () => {
    const override: Partial<DynamicDailyExpenditureInput> = {
      outsideWorkWalking: { distanceKm: 4.6, averageSpeedKmh: 4.6 },
      occupational: {
        category: null,
        durationHours: 0,
        intervals: [{
          category: "standingLight", durationHours: 8, breakDurationHours: 0.5,
          workWalkingDistanceKm: 4.6, averageWalkingSpeedKmh: 4.6,
        }],
      },
    };
    const first = calculate(override);
    const second = calculate({ ...override, walkingBands: "v2" });
    expect(second.outsideWorkWalkingActivityKcalPerDay!).toBeGreaterThan(first.outsideWorkWalkingActivityKcalPerDay!);
    expect(second.occupationalActivityKcalPerDay!).toBeGreaterThan(first.occupationalActivityKcalPerDay!);
  });

  it("sums multiple occupational intervals using the same individualized MET primitive", () => {
    const result = calculate({
      occupational: {
        category: null,
        durationHours: 0,
        intervals: [
          { category: "standingLight", durationHours: 4 },
          { category: "manualModerate", durationHours: 4 },
        ],
      },
    });
    const expected = calculateOccupationalActivity({
      category: "standingLight", durationHours: 4,
      weightKg: result.currentPredictedWeightKg, rmrKcalPerDay: result.dynamicRmrKcalPerDay,
    }) + calculateOccupationalActivity({
      category: "manualModerate", durationHours: 4,
      weightKg: result.currentPredictedWeightKg, rmrKcalPerDay: result.dynamicRmrKcalPerDay,
    });
    expect(result.occupationalActivityKcalPerDay).toBeCloseTo(expected, 12);
  });

  it("uses reconstructed work walking once and residual MET only for remaining time", () => {
    const result = calculate({
      outsideWorkWalking: { distanceKm: 2.6, averageSpeedKmh: 5 },
      strength: { durationMinutes: 0 },
      occupational: {
        category: null,
        durationHours: 0,
        intervals: [{
          category: "manualLight",
          durationHours: 8,
          workWalkingDistanceKm: 2.5,
          averageWalkingSpeedKmh: 5,
        }],
      },
    });
    const weight = result.currentPredictedWeightKg;
    const restingPerHour = result.dynamicRmrKcalPerDay / 24;
    const expectedWorkWalking = 3.8 * weight * 0.5 - restingPerHour * 0.5;
    const expectedResidual = 2.3 * weight * 7.5 - restingPerHour * 7.5;
    expect(result.occupationalActivityKcalPerDay)
      .toBeCloseTo(expectedWorkWalking + expectedResidual, 12);
    expect(result.outsideWorkWalkingActivityKcalPerDay).toBeCloseTo(
      3.8 * weight * 0.52 - restingPerHour * 0.52,
      12,
    );
  });

  it("excludes an explicit break from the occupational component only", () => {
    const result = calculate({
      outsideWorkWalking: { distanceKm: 0, averageSpeedKmh: null },
      strength: { durationMinutes: 0 },
      occupational: {
        category: null,
        durationHours: 0,
        intervals: [{
          category: "manualLight",
          durationHours: 8,
          breakDurationHours: 0.5,
          workWalkingDistanceKm: 2.5,
          averageWalkingSpeedKmh: 5,
        }],
      },
    });
    const weight = result.currentPredictedWeightKg;
    const rest = result.dynamicRmrKcalPerDay / 24;
    const expectedWalking = 3.8 * weight * 0.5 - rest * 0.5;
    const expectedResidual = 2.3 * weight * 7 - rest * 7;
    expect(result.occupationalActivityKcalPerDay)
      .toBeCloseTo(expectedWalking + expectedResidual, 12);
    expect(result.dynamicRmrKcalPerDay).toBe(1_600);
    expect(result.tefKcalPerDay).toBeCloseTo(222.6, 12);
  });

  it("preserves zero and missing semantics for occupational interval lists", () => {
    expect(calculate({
      occupational: { category: "manualModerate", durationHours: 8, intervals: [] },
    }).occupationalActivityKcalPerDay).toBe(0);
    expect(calculate({
      occupational: {
        category: null, durationHours: 0,
        intervals: [{ category: null, durationHours: 0 }],
      },
    }).occupationalActivityKcalPerDay).toBe(0);
    expect(calculate({
      occupational: {
        category: null, durationHours: 0,
        intervals: [{ category: "manualLight", durationHours: null }],
      },
    }).occupationalActivityKcalPerDay).toBeNull();
    expect(calculate({
      occupational: {
        category: null, durationHours: 0,
        intervals: [{ category: null, durationHours: 1 }],
      },
    }).occupationalActivityKcalPerDay).toBeNull();
  });

  it("rejects interval lists whose total occupational duration exceeds one day", () => {
    expect(() => calculate({
      occupational: {
        category: null, durationHours: 0,
        intervals: [
          { category: "standingLight", durationHours: 12.1 },
          { category: "manualLight", durationHours: 12 },
        ],
      },
    })).toThrow("must not exceed 24");
  });

  it("recalculates identical walking behavior from current weight exactly once", () => {
    const at80 = calculate({
      bodyComposition: {
        fatMassKg: 20,
        leanTissueKg: 40,
        glycogenKg: 0,
        baselineExtracellularFluidLiters: 20,
        extracellularFluidDeviationLiters: 0,
      },
    });
    const at72 = calculate({
      bodyComposition: {
        fatMassKg: 15,
        leanTissueKg: 37,
        glycogenKg: 0,
        baselineExtracellularFluidLiters: 20,
        extracellularFluidDeviationLiters: 0,
      },
    });
    expect(at80.currentPredictedWeightKg).toBe(80);
    expect(at72.currentPredictedWeightKg).toBe(72);
    expect(at72.outsideWorkWalkingActivityKcalPerDay).toBeLessThan(
      at80.outsideWorkWalkingActivityKcalPerDay!,
    );
    const directAt72 = calculateWalkingActivity({
      weightKg: 72,
      rmrKcalPerDay: at72.dynamicRmrKcalPerDay,
      distanceKm: 5,
      averageSpeedKmh: 5,
    });
    expect(at72.outsideWorkWalkingActivityKcalPerDay).toBe(directAt72);
    expect(at72.outsideWorkWalkingActivityKcalPerDay).not.toBeCloseTo(
      directAt72! * (72 / 80),
      10,
    );
  });

  it("keeps RMR water-independent while total-mass activity responds to water", () => {
    const dry = calculate({
      bodyComposition: {
        ...bodyComposition,
        glycogenKg: 0.25,
        extracellularFluidDeviationLiters: -1,
      },
    });
    const waterRich = calculate({
      bodyComposition: {
        ...bodyComposition,
        glycogenKg: 0.75,
        extracellularFluidDeviationLiters: 1,
      },
    });
    expect(waterRich.dynamicRmrKcalPerDay).toBe(dry.dynamicRmrKcalPerDay);
    expect(waterRich.currentPredictedWeightKg).toBeGreaterThan(dry.currentPredictedWeightKg);
    expect(waterRich.outsideWorkWalkingActivityKcalPerDay).toBeGreaterThan(
      dry.outsideWorkWalkingActivityKcalPerDay!,
    );
  });

  it("passes current dynamic RMR into the resting subtraction", () => {
    const lowerLean = calculate({
      bodyComposition: { ...bodyComposition, leanTissueKg: 35 },
    });
    expect(lowerLean.dynamicRmrKcalPerDay).toBe(1_490);
    expect(lowerLean.outsideWorkWalkingActivityKcalPerDay).toBeCloseTo(
      3.8 * lowerLean.currentPredictedWeightKg - 1_490 / 24,
      12,
    );
  });

  it("treats explicit no activity and zero macros as known zero", () => {
    const result = calculate({
      macros: { proteinG: 0, carbsG: 0, fatG: 0 },
      outsideWorkWalking: { distanceKm: 0, averageSpeedKmh: null },
      strength: { durationMinutes: 0 },
      occupational: { category: null, durationHours: 0 },
      adaptiveThermogenesisKcalPerDay: 0,
    });
    expect(result).toMatchObject({
      tefKcalPerDay: 0,
      outsideWorkWalkingActivityKcalPerDay: 0,
      strengthActivityKcalPerDay: 0,
      workoutActivityKcalPerDay: null,
      occupationalActivityKcalPerDay: 0,
      activityKcalPerDay: 0,
      adaptiveThermogenesisKcalPerDay: 0,
      modelTdeeBeforePersonalizationKcalPerDay: 1_600,
    });
  });

  it.each([
    { macros: { proteinG: null, carbsG: 200, fatG: 70 } },
    { outsideWorkWalking: { distanceKm: null, averageSpeedKmh: 5 } },
    { strength: { durationMinutes: null } },
    { occupational: { category: "standingLight" as const, durationHours: null } },
    { occupational: { category: null, durationHours: 4 } },
    { adaptiveThermogenesisKcalPerDay: null },
  ])("keeps missing input unavailable rather than manufacturing zero", (override) => {
    const result = calculate(override);
    expect(result.modelTdeeBeforePersonalizationKcalPerDay).toBeNull();
  });

  it("keeps activity unavailable when one activity component is missing", () => {
    const result = calculate({ strength: { durationMinutes: undefined } });
    expect(result.strengthActivityKcalPerDay).toBeNull();
    expect(result.activityKcalPerDay).toBeNull();
  });

  it("accepts decimal behavior and positive AT", () => {
    const result = calculate({
      outsideWorkWalking: { distanceKm: 4.25, averageSpeedKmh: 4.75 },
      strength: { durationMinutes: 42.5 },
      occupational: { category: "manualLight", durationHours: 3.25 },
      adaptiveThermogenesisKcalPerDay: 12.75,
    });
    expect(result.modelTdeeBeforePersonalizationKcalPerDay).toBeGreaterThan(0);
    expect(Object.values(result).every((value) => value === null || Number.isFinite(value))).toBe(true);
  });

  it("applies one global Activity calibration and additive offset exactly once", () => {
    const result = calculate({
      personalization: {
        personalOffsetKcalPerDay: 120,
        activityCalibration: 0.8,
      },
    });
    expect(result.activityKcalPerDay).toBeCloseTo(1_175.425, 12);
    expect(result.calibratedActivityKcalPerDay).toBeCloseTo(940.34, 12);
    expect(result.modelTdeeBeforePersonalizationKcalPerDay).toBeCloseTo(2_958.025, 12);
    expect(result.personalizedTdeeKcalPerDay).toBeCloseTo(2_842.94, 12);
    expect(result.personalOffsetKcalPerDay).toBe(120);
    expect(result.activityCalibration).toBe(0.8);
  });

  it("keeps personalized expenditure unavailable when the raw total is unavailable", () => {
    const result = calculate({
      strength: { durationMinutes: null },
      personalization: { personalOffsetKcalPerDay: 100, activityCalibration: 1.1 },
    });
    expect(result.calibratedActivityKcalPerDay).toBeNull();
    expect(result.personalizedTdeeKcalPerDay).toBeNull();
  });

  it.each([
    { adaptiveThermogenesisKcalPerDay: Number.NaN },
    { adaptiveThermogenesisKcalPerDay: Number.POSITIVE_INFINITY },
    { occupational: { category: "manualLight" as const, durationHours: Number.NaN } },
    { occupational: { category: "manualLight" as const, durationHours: -1 } },
    { occupational: { category: "manualLight" as const, durationHours: 25 } },
    { occupational: { category: "invalid" as "manualLight", durationHours: 1 } },
    { personalization: { personalOffsetKcalPerDay: Number.NaN, activityCalibration: 1 } },
    { personalization: { personalOffsetKcalPerDay: 0, activityCalibration: Number.NaN } },
    { personalization: { personalOffsetKcalPerDay: 0, activityCalibration: -0.1 } },
  ])("rejects invalid daily input", (override) => {
    expect(() => calculate(override)).toThrow();
  });

  it("rejects a nonpositive completed total caused by an impossible AT state", () => {
    expect(() => calculate({
      adaptiveThermogenesisKcalPerDay: -10_000,
    })).toThrow(/positive and finite/);
  });

  it("rejects a nonfinite completed total rather than emitting Infinity", () => {
    expect(() => calculate({
      macros: { proteinG: 1e308, carbsG: 1e308, fatG: 1e308 },
    })).toThrow(/positive and finite/);
  });

  it("rejects nonpositive or nonfinite personalized expenditure", () => {
    expect(() => calculate({
      personalization: { personalOffsetKcalPerDay: -10_000, activityCalibration: 1 },
    })).toThrow(/personalized model expenditure/);
    expect(() => calculate({
      personalization: { personalOffsetKcalPerDay: 0, activityCalibration: 1e308 },
    })).toThrow(/calibrated Activity/);
  });
});
