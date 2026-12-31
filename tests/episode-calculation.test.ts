import { describe, expect, it } from "vitest";
import { simulateDays, type CompleteSimulationDay, type PhysiologicalDailyInput } from "@/model/physiological-simulator";
import {
  applyInBodyStateAnchor,
  calculateEpisodeHistory,
  type InBodyStateAnchor,
} from "@/modules/model-episodes/episode-calculation";
import { reconstructBodyWeightKg } from "@/model/body-composition/state";
import { buildSimulationDays } from "@/modules/model-episodes/simulation-input-builder";
import type { BuiltSimulationDay, PersistedEpisode } from "@/modules/model-episodes/model-episode.types";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { persistedEpisodeFixture, sourceDay } from "./model-episode-fixtures";
import { observedNutritionProvenance } from "@/modules/model-episodes/nutrition-gap-bridge";

function modelDay(date: string, index: number, varied: boolean): PhysiologicalDailyInput {
  const distance = varied ? 1 + index * 0.08 : 5;
  const durationHours = varied ? Math.min(9, 1 + index * 0.05) : 4;
  return {
    date,
    caloriesKcal: 2_300,
    proteinG: 150,
    fatG: 70,
    carbsG: 200,
    outsideWorkWalkingDistanceKm: distance,
    averageWalkingSpeedKmh: 5,
    strengthTrainingMinutes: varied ? Math.min(120, index * 0.75) : 45,
    occupationalActivity: {
      category: null,
      durationHours: 0,
      intervals: [{ category: varied ? "manualModerate" : "standingLight", durationHours }],
    },
    sodiumChangeMgPerDay: null,
    measuredWeightKg: null,
  };
}

function complete(result: ReturnType<typeof simulateDays>[number]): CompleteSimulationDay {
  if (result.status !== "complete") throw new Error(`unexpected ${result.status}`);
  return result;
}

function builtHistory(input: {
  episode: PersistedEpisode;
  count: number;
  varied: boolean;
  personalOffsetKcalPerDay: number;
  activityCalibration: number;
}): BuiltSimulationDay[] {
  const rawDays = Array.from({ length: input.count }, (_, index) => (
    modelDay(addCalendarDays(input.episode.startDate, index), index, input.varied)
  ));
  const generated = simulateDays({
    initialState: input.episode.initialState,
    parameters: input.episode.simulatorParameters,
    days: rawDays,
    options: { ecfPolicy: input.episode.ecfPolicy },
    personalization: {
      personalOffsetKcalPerDay: input.personalOffsetKcalPerDay,
      activityCalibration: input.activityCalibration,
    },
  }).map(complete);
  return rawDays.map((day, index) => ({
    input: {
      ...day,
      occupationalActivity: {
        ...day.occupationalActivity,
        intervals: day.occupationalActivity.intervals?.map((interval) => ({ ...interval })),
      },
      measuredWeightKg: generated[index].calculations.endWeightKg
        + [0, 0.05, -0.04, 0.02][index % 4],
    },
    sourceQuality: {
      status: "complete",
      issues: [],
      workIntervalCount: 1,
      workWalkingDistanceKm: 2,
      outsideWorkWalkingDistanceKm: day.outsideWorkWalkingDistanceKm ?? null,
      sourceObservationFields: ["dailyHealthData"],
      nutrition: observedNutritionProvenance(),
    },
  }));
}

/** v8 fills short gaps of a month (scale-fit-gap-bridge.test.ts); unknown days are what v7 does. */
const episodeKeepingUnknownDays = (startDate: string) => ({
  ...persistedEpisodeFixture(startDate), modelVersion: "bodycast-physiology-v7",
});

describe("two-pass episode calculation", () => {
  it("retains defaults for short history and is bit-for-bit deterministic", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({
      episode, count: 14, varied: true,
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    const before = structuredClone(days);
    const first = calculateEpisodeHistory({ episode, days });
    const second = calculateEpisodeHistory({ episode, days });
    expect(first).toEqual(second);
    expect(first.calibration.status).toBe("insufficient-history");
    expect(first.calibration.parameters).toEqual({
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    expect(first.dailyStates).toHaveLength(14);
    expect(first.dailyStates.every(({ status }) => status === "complete")).toBe(true);
    expect(days).toEqual(before);
  });

  it("retains the absolute initialization offset when post-start history is insufficient", () => {
    const episode = {
      ...persistedEpisodeFixture("2026-01-01"),
      initialPersonalOffsetKcalPerDay: -180,
      personalOffsetKcalPerDay: -180,
    };
    const result = calculateEpisodeHistory({
      episode,
      days: builtHistory({ episode, count: 14, varied: true,
        personalOffsetKcalPerDay: -180, activityCalibration: 1 }),
    });
    expect(result.calibration.status).toBe("insufficient-history");
    expect(result.calibration.parameters).toEqual({
      personalOffsetKcalPerDay: -180, activityCalibration: 1,
    });
  });

  it("uses the applied offset rather than an unapplied weak initialization estimate", () => {
    const episode = {
      ...persistedEpisodeFixture("2026-01-01"),
      initialPersonalOffsetKcalPerDay: -345,
      personalOffsetKcalPerDay: 0,
    };
    const result = calculateEpisodeHistory({
      episode,
      days: builtHistory({ episode, count: 14, varied: true,
        personalOffsetKcalPerDay: 0, activityCalibration: 1 }),
    });
    expect(result.calibration.status).toBe("insufficient-history");
    expect(result.calibration.parameters.personalOffsetKcalPerDay).toBe(0);
  });

  it("returns to the uncalibrated offset when newer data no longer support an earlier fit", () => {
    const episode = {
      ...persistedEpisodeFixture("2026-01-01"),
      personalOffsetKcalPerDay: 250,
      initializationDiagnostics: { application: { appliedOffsetKcalPerDay: 0 } },
    };
    const days = builtHistory({ episode, count: 42, varied: true,
      personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const result = calculateEpisodeHistory({ episode, days });
    expect(result.calibration.status).toBe("defaults-retained");
    expect(result.calibration.parameters).toEqual({ personalOffsetKcalPerDay: 0, activityCalibration: 1 });
  });

  it("performs accepted offset-only calibration before the persisted pass", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const result = calculateEpisodeHistory({
      episode,
      days: builtHistory({
        episode, count: 42, varied: true,
        personalOffsetKcalPerDay: 140, activityCalibration: 1,
      }),
    });
    expect(result.calibration.status).toBe("offset-only");
    // Six weeks of weight with day-to-day water drift still leave some pull to the default.
    expect(result.calibration.parameters.personalOffsetKcalPerDay).toBeGreaterThan(110);
    expect(result.calibration.parameters.personalOffsetKcalPerDay).toBeLessThan(145);
    expect(result.dailyStates.at(-1)?.energyExpenditureKcal).toBeGreaterThan(0);
  });

  it("performs fully calibrated two-parameter application history", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const result = calculateEpisodeHistory({
      episode,
      days: builtHistory({
        episode, count: 180, varied: true,
        personalOffsetKcalPerDay: 120, activityCalibration: 0.88,
      }),
    });
    expect(result.calibration.status).toBe("fully-calibrated");
    expect(Math.abs(result.calibration.parameters.personalOffsetKcalPerDay - 120))
      .toBeLessThan(35);
    expect(Math.abs(result.calibration.parameters.activityCalibration - 0.88))
      .toBeLessThan(0.03);
    expect(result.dailyStates.at(-1)).toMatchObject({
      status: "complete",
      date: addCalendarDays(episode.startDate, 179),
      modelVersion: "bodycast-physiology-v8",
    });
  });

  it("freezes the deterministic prefix and records an unknown interval", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({
      episode, count: 3, varied: false,
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    days[1].input.caloriesKcal = null;
    days[1].sourceQuality = {
      ...days[1].sourceQuality,
      status: "missing-nutrition",
      issues: ["caloriesKcal"],
    };
    const result = calculateEpisodeHistory({ episode, days });
    expect(result.calibration.status).toBe("insufficient-history");
    expect(result.dailyStates.map(({ status }) => status))
      .toEqual(["complete"]);
    expect(result.unknownIntervals).toEqual([expect.objectContaining({
      startDate: days[1].input.date,
      lastUnknownDate: days[1].input.date,
      endDate: days[1].input.date,
      anchorDate: days[0].input.date,
      firstPostGapObservationDate: days[2].input.date,
      postGapObservedDayCount: 1,
      recoveryRequired: true,
    })]);
    expect(result.unknownIntervals[0].missingTransitionFields).toContain("caloriesKcal");
    expect(result.latestModeledDate).toBe(days[0].input.date);
  });

  it("calibrates on both sides of an unknown interval without modeling the days after it", () => {
    const episode = episodeKeepingUnknownDays("2026-01-01");
    const days = builtHistory({
      episode, count: 45, varied: true,
      personalOffsetKcalPerDay: 100, activityCalibration: 0.9,
    });
    for (const index of [20, 21, 22]) {
      days[index].input.caloriesKcal = null;
      days[index].input.proteinG = null;
      days[index].input.fatG = null;
      days[index].input.carbsG = null;
    }
    const result = calculateEpisodeHistory({ episode, days });
    expect(result.dailyStates).toHaveLength(20);
    expect(result.calibration.diagnostics.historyDays).toBe(42);
    expect(result.calibration.diagnostics.observationCount).toBe(42);
    expect(result.unknownIntervals[0].postGapObservedDayCount).toBe(22);
    expect(result.unknownIntervals[0].postGapObservationDates.at(-1)).toBe("2026-02-14");
  });

  it("recomputes later state when an earlier historical source value changes", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({
      episode, count: 10, varied: false,
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    const original = calculateEpisodeHistory({ episode, days });
    const changed = structuredClone(days);
    changed[0].input.caloriesKcal! += 500;
    const recalculated = calculateEpisodeHistory({ episode, days: changed });
    expect(recalculated.dailyStates.at(-1)?.endWeightKg)
      .not.toBe(original.dailyStates.at(-1)?.endWeightKg);
  });

  it("runs an exact suffix from D-1 when calibration inputs remain compatible", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({
      episode, count: 32, varied: true,
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    // A bridged day no longer ends the calibration history, so any later edit
    // changes the calibration fingerprint and correctly forces a full replay.
    days[5]!.sourceQuality = {
      ...days[5]!.sourceQuality,
      nutrition: { ...days[5]!.sourceQuality.nutrition, source: "imputed-local", dependency: "imputed-direct" },
    };
    const original = calculateEpisodeHistory({ episode, days });
    const fromDate = days[20]!.input.date;
    const predecessorDate = days[19]!.input.date;
    const predecessor = original.dailyStates[19]!;
    const changedDays = structuredClone(days);
    const fullReplay = calculateEpisodeHistory({ episode, days: changedDays });
    const suffixReplay = calculateEpisodeHistory({
      episode,
      days: changedDays,
      resume: {
        fromDate,
        predecessorDate,
        predecessorState: {
          ...episode.initialState,
          fatMassKg: predecessor.fatMassKg!,
          leanTissueKg: predecessor.leanTissueKg!,
          glycogenKg: predecessor.glycogenKg!,
          extracellularFluidDeviationLiters: predecessor.extracellularFluidDeviationLiters!,
          adaptiveThermogenesisKcalPerDay: predecessor.adaptiveThermogenesisKcalPerDay!,
          weightFilterState: {
            estimatedWeightKg: predecessor.filteredWeightKg!,
            varianceKg2: predecessor.weightFilterVarianceKg2!,
          },
        },
        persistedCalibrationInputFingerprint: original.calibrationInputFingerprint,
      },
    });
    expect(suffixReplay.replayMode).toBe("suffix");
    expect(suffixReplay.dailyStates).toEqual(fullReplay.dailyStates.slice(20));
    expect(suffixReplay.dailyStates[0]?.date).toBe(fromDate);
    expect(suffixReplay.dailyStates.some(({ date }) => date < fromDate)).toBe(false);
  });

  it("falls back to full simulation when calibration or predecessor compatibility changes", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({
      episode, count: 24, varied: true,
      personalOffsetKcalPerDay: 0, activityCalibration: 1,
    });
    days[4]!.sourceQuality = {
      ...days[4]!.sourceQuality,
      nutrition: { ...days[4]!.sourceQuality.nutrition, source: "imputed-local", dependency: "imputed-direct" },
    };
    const original = calculateEpisodeHistory({ episode, days });
    const fromDate = days[16]!.input.date;
    const predecessorDate = days[15]!.input.date;
    const predecessor = original.dailyStates[15]!;
    const resume = {
      fromDate,
      predecessorDate,
      predecessorState: {
        ...episode.initialState,
        fatMassKg: predecessor.fatMassKg!,
        leanTissueKg: predecessor.leanTissueKg!,
        glycogenKg: predecessor.glycogenKg!,
        extracellularFluidDeviationLiters: predecessor.extracellularFluidDeviationLiters!,
        adaptiveThermogenesisKcalPerDay: predecessor.adaptiveThermogenesisKcalPerDay!,
        weightFilterState: { estimatedWeightKg: predecessor.filteredWeightKg!, varianceKg2: predecessor.weightFilterVarianceKg2! },
      },
      persistedCalibrationInputFingerprint: original.calibrationInputFingerprint,
    };
    const changedCalibrationDays = structuredClone(days);
    changedCalibrationDays[1]!.input.caloriesKcal! += 100;
    expect(calculateEpisodeHistory({ episode, days: changedCalibrationDays, resume }).replayMode).toBe("full");
    expect(calculateEpisodeHistory({
      episode,
      days,
      resume: { ...resume, predecessorDate: addCalendarDays(fromDate, -2) },
    }).replayMode).toBe("full");
    expect(calculateEpisodeHistory({
      episode,
      days,
      resume: { ...resume, persistedCalibrationInputFingerprint: "legacy-null-or-incompatible" },
    }).replayMode).toBe("full");
  });

  it("advances across an imputed gap and keeps the days on both sides in calibration", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const sources = Array.from({ length: 35 }, (_, index) => sourceDay(
      addCalendarDays(episode.startDate, index),
      index === 12
        ? { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null }
        : { weightKg: 80 + index * 0.01 },
    ));
    const days = buildSimulationDays({
      from: episode.startDate,
      to: addCalendarDays(episode.startDate, 34),
      sources: { days: sources, snapshots: [], workIntervals: [] },
      baselineNutritionFallback: episode.baselineNutritionFallback,
      nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
    });
    const result = calculateEpisodeHistory({ episode, days });
    expect(result.dailyStates.every(({ status }) => status === "complete")).toBe(true);
    expect(result.dailyStates[12]).toMatchObject({
      dataQuality: "estimated",
      nutrition: { source: "imputed-local", dependency: "imputed-direct" },
    });
    expect(result.dailyStates[13]).toMatchObject({
      dataQuality: "estimated",
      nutrition: { source: "observed", dependency: "imputed-downstream" },
    });
    expect(result.calibrationNutritionDiagnostics).toMatchObject({
      imputedNutritionDays: 1,
      calibrationEligibleObservedDays: 35,
      calibrationExcludedDependentDays: 0,
      firstImputedNutritionDate: addCalendarDays(episode.startDate, 12),
    });
    expect(result.calibration.diagnostics.historyDays).toBe(35);
  });

  it("replaces an imputed trajectory when the real nutrition later arrives", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const dates = Array.from({ length: 6 }, (_, index) => addCalendarDays(episode.startDate, index));
    const missingSources = dates.map((date, index) => sourceDay(date, index === 2 ? {
      caloriesKcal: null, proteinG: null, fatG: null, carbsG: null,
    } : {}));
    const build = (sources: typeof missingSources) => buildSimulationDays({
      from: dates[0], to: dates.at(-1)!,
      sources: { days: sources, snapshots: [], workIntervals: [] },
      baselineNutritionFallback: episode.baselineNutritionFallback,
    });
    const estimated = calculateEpisodeHistory({ episode, days: build(missingSources) });
    const observedSources = structuredClone(missingSources);
    observedSources[2] = sourceDay(dates[2], {
      caloriesKcal: 3_000, proteinG: 180, fatG: 100, carbsG: 330,
    });
    const observed = calculateEpisodeHistory({ episode, days: build(observedSources) });
    expect(estimated.dailyStates[2].nutrition.source).toBe("imputed-local");
    expect(observed.dailyStates[2].nutrition.source).toBe("observed");
    expect(observed.dailyStates.at(-1)?.endWeightKg)
      .not.toBe(estimated.dailyStates.at(-1)?.endWeightKg);
  });
});

describe("InBody state anchors", () => {
  const anchorDate = (episode: { startDate: string }, index: number) => addCalendarDays(episode.startDate, index);

  it("resets fat, lean and reported ECW while keeping modeled glycogen and matching the reported weight", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const end = { ...episode.initialState, glycogenKg: 0.45, extracellularFluidDeviationLiters: 0.3 };
    const anchor: InBodyStateAnchor = {
      measurementId: 1, measuredOn: "2026-01-15", deviceModel: "InBody 580",
      weightKg: 80, fatMassKg: 16, extracellularWaterL: 17.2,
    };
    const anchored = applyInBodyStateAnchor(end, anchor);
    expect(anchored.fatMassKg).toBe(16);
    expect(anchored.glycogenKg).toBe(0.45);
    expect(anchored.extracellularFluidDeviationLiters + anchored.baselineExtracellularFluidLiters).toBeCloseTo(17.2, 9);
    expect(reconstructBodyWeightKg(anchored)).toBeCloseTo(80, 9);
  });

  it("keeps the modeled extracellular fluid when the report has no ECW", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const end = { ...episode.initialState, extracellularFluidDeviationLiters: 0.25 };
    const anchored = applyInBodyStateAnchor(end, {
      measurementId: 2, measuredOn: "2026-01-15", deviceModel: "InBody 580",
      weightKg: 80, fatMassKg: 16, extracellularWaterL: null,
    });
    expect(anchored.extracellularFluidDeviationLiters).toBe(0.25);
    expect(reconstructBodyWeightKg(anchored)).toBeCloseTo(80, 9);
  });

  it("refuses an anchor that cannot yield a positive lean state", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    expect(() => applyInBodyStateAnchor(episode.initialState, {
      measurementId: 3, measuredOn: "2026-01-15", deviceModel: "InBody 580",
      weightKg: 20, fatMassKg: 25, extracellularWaterL: null,
    })).toThrow(/cannot anchor/);
  });

  it("resets a day without nutrition from its report, carries glycogen, and resumes from the report", () => {
    const episode = episodeKeepingUnknownDays("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const date = days[15].input.date;
    days[15].input.caloriesKcal = null;
    days[15].sourceQuality = { ...days[15].sourceQuality, status: "missing-nutrition", issues: ["caloriesKcal"] };
    const anchor: InBodyStateAnchor = {
      measurementId: 9, measuredOn: date, deviceModel: "InBody 580",
      weightKg: 79.5, fatMassKg: 14, extracellularWaterL: 16.8,
    };
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    const onDate = result.dailyStates.find((row) => row.date === date);
    const before = result.dailyStates.find((row) => row.date === days[14].input.date);
    const next = result.dailyStates.find((row) => row.date === days[16].input.date);

    expect(onDate).toMatchObject({ status: "incomplete", fatMassKg: 14, endWeightKg: 79.5, energyIntakeKcal: null });
    expect(onDate?.sourceQuality.inBodyAnchor).toMatchObject({
      measurementId: 9, measuredOn: date, glycogenCarriedFrom: days[14].input.date,
    });
    expect(onDate?.glycogenKg).toBe(before?.glycogenKg);
    expect(next?.status).toBe("complete");
    expect(next?.startWeightKg).toBeCloseTo(79.5, 6);
    // The report day is an anchor, not an unknown interval, so nothing is left awaiting recovery.
    expect(result.unknownIntervals.some((interval) => interval.lastUnknownDate === date)).toBe(false);
    expect(result.continuityStatus).toBe("resolved");
  });

  it("records a report on the last day without nutrition as a report-only row", () => {
    const episode = episodeKeepingUnknownDays("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const date = days[29].input.date;
    days[29].input.caloriesKcal = null;
    days[29].sourceQuality = { ...days[29].sourceQuality, status: "missing-nutrition", issues: ["caloriesKcal"] };
    const anchor: InBodyStateAnchor = {
      measurementId: 11, measuredOn: date, deviceModel: "InBody 580",
      weightKg: 78, fatMassKg: 13, extracellularWaterL: null,
    };
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    expect(result.dailyStates.find((row) => row.date === date)).toMatchObject({ status: "incomplete", fatMassKg: 13, endWeightKg: 78 });
    expect(result.dailyStates.filter((row) => row.status === "complete").at(-1)?.date).toBe(days[28].input.date);
  });

  it("applies a report dated after the last simulated day to the carried state", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const lastDate = days[29].input.date;
    const date = addCalendarDays(lastDate, 1);
    const anchor: InBodyStateAnchor = {
      measurementId: 10, measuredOn: date, deviceModel: "InBody 580",
      weightKg: 80, fatMassKg: 15, extracellularWaterL: null,
    };
    // A report dated after the last day has no row in the history, so it must not be applied as a day.
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    expect(result.dailyStates.some((row) => row.date === date)).toBe(false);
    expect(result.dailyStates.filter((row) => row.status === "complete").at(-1)?.date).toBe(lastDate);
  });

  it("skips an unusable report instead of failing the whole replay", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const date = anchorDate(episode, 12);
    const unusable: InBodyStateAnchor = {
      measurementId: 8, measuredOn: date, deviceModel: "InBody 580",
      weightKg: 20, fatMassKg: 25, extracellularWaterL: null,
    };
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [unusable] });
    expect(result.dailyStates).toHaveLength(days.length);
    expect(result.dailyStates.filter((row) => row.sourceQuality.inBodyAnchor)).toEqual([]);
    // The rejection is reported, and continuity must not treat its date as an anchor.
    expect(result.rejectedInBodyAnchors.map(({ anchor }) => anchor.measurementId)).toEqual([8]);
    expect(result.unknownIntervals.some((interval) => interval.anchorDate === date)).toBe(false);
  });

  it("is a no-op when no anchors are supplied", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    expect(calculateEpisodeHistory({ episode, days, inBodyAnchors: [] }))
      .toEqual(calculateEpisodeHistory({ episode, days }));
  });

  it("writes the anchored state on its date and continues from it", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    const date = anchorDate(episode, 15);
    const anchor: InBodyStateAnchor = {
      measurementId: 7, measuredOn: date, deviceModel: "InBody 580",
      weightKg: 79.5, fatMassKg: 14, extracellularWaterL: 16.8,
    };
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    const onDate = result.dailyStates.find((row) => row.date === date);
    const next = result.dailyStates.find((row) => row.date === anchorDate(episode, 16));
    expect(onDate?.fatMassKg).toBe(14);
    expect(onDate?.endWeightKg).toBe(79.5);
    expect(onDate?.sourceQuality.inBodyAnchor).toEqual({
      measurementId: 7, measuredOn: date, deviceModel: "InBody 580", extracellularWaterAnchored: true,
    });
    expect(next?.startWeightKg).toBeCloseTo(79.5, 6);
    expect(result.dailyStates.filter((row) => row.sourceQuality.inBodyAnchor).map((row) => row.date)).toEqual([date]);
  });

  it("closes an unbridgeable nutrition gap with a later report and keeps its days unknown", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    for (const index of [10, 11, 12]) {
      days[index].input.caloriesKcal = null;
      days[index].sourceQuality = { ...days[index].sourceQuality, status: "missing-nutrition", issues: ["caloriesKcal"] };
    }
    const anchorOn = days[15].input.date;
    const anchor: InBodyStateAnchor = {
      measurementId: 9, measuredOn: anchorOn, deviceModel: "InBody 580",
      weightKg: 79.5, fatMassKg: 14, extracellularWaterL: 16.8,
    };
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    const modeledDates = result.dailyStates.map((row) => row.date);
    expect(result.continuityStatus).toBe("resolved");
    expect(result.unknownIntervals).toEqual([expect.objectContaining({
      startDate: days[10].input.date,
      lastUnknownDate: days[12].input.date,
      recoveryRequired: false,
    })]);
    expect(modeledDates).not.toContain(days[10].input.date);
    expect(modeledDates).not.toContain(days[12].input.date);
    expect(modeledDates).toContain(anchorOn);
    expect(result.dailyStates.find((row) => row.date === anchorOn)?.fatMassKg).toBe(14);
    expect(result.latestModeledDate).toBe(days[29].input.date);
  });

  it("keeps a gap unresolved when no usable report follows it", () => {
    const episode = persistedEpisodeFixture("2026-01-01");
    const days = builtHistory({ episode, count: 30, varied: true, personalOffsetKcalPerDay: 0, activityCalibration: 1 });
    for (const index of [10, 11, 12]) {
      days[index].input.caloriesKcal = null;
      days[index].sourceQuality = { ...days[index].sourceQuality, status: "missing-nutrition", issues: ["caloriesKcal"] };
    }
    const result = calculateEpisodeHistory({ episode, days, inBodyAnchors: [] });
    expect(result.continuityStatus).toBe("awaiting-recovery");
    expect(result.latestModeledDate).toBe(days[9].input.date);
  });
});
