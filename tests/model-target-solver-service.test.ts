import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ForecastResult } from "@/modules/model-forecast/forecast.types";
import { persistedEpisodeFixture } from "./model-episode-fixtures";

const mocks = vi.hoisted(() => ({
  repositoryConstructor: vi.fn(), getActive: vi.fn(), getById: vi.fn(), prepare: vi.fn(), forecast: vi.fn(),
  savedDay: vi.fn(),
}));

vi.mock("@/modules/model-forecast/latest-saved-model-day", () => ({
  readLatestSavedModelDay: mocks.savedDay,
}));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    constructor(...args: unknown[]) { mocks.repositoryConstructor(...args); }
    getActive = mocks.getActive;
    getById = mocks.getById;
  },
}));
vi.mock("@/modules/model-forecast/model-forecast.service", () => ({
  prepareModelForecast: mocks.prepare,
}));

import { solveModelEpisodeTarget } from "@/modules/model-target-solver/model-target-solver.service";

const episode = persistedEpisodeFixture("2026-08-22");
const now = new Date("2026-08-24T12:00:00Z");
const scenarioTemplate = {
  mode: "fixed" as const,
  schedule: { defaultDay: {
    nutrition: { caloriesKcal: 2_400, proteinG: 180, fatG: 80, carbsG: 250 },
    outsideWorkWalkingDistanceKm: 5,
    averageWalkingSpeedKmh: 5,
    strengthTrainingMinutes: 0,
    occupation: [],
  } },
};
const request = {
  goal: { metric: "weightKg" as const, targetValueKg: 80, goalDate: "2026-09-22" },
  control: { type: "daily-calorie-center" as const,
    constraints: { minCaloriesKcal: 1_600, maxCaloriesKcal: 3_200 },
    nutritionAdjustmentPolicy: { type: "proportional-template" as const } },
  scenarioTemplate,
  seed: 17,
  solverConfig: { searchPathCount: 8, finalPathCount: 32, coarseGridPoints: 3, maxEvaluations: 8,
    targetToleranceKg: 0.05, candidateResolutionKcal: 10, monotonicityToleranceKg: 0.01 },
};

function forecastResult(caloriesKcal: number, pathCount: number, quality: "deterministic" | "degraded" = "deterministic"): ForecastResult {
  const median = 76 + caloriesKcal / 600;
  const summary = { mean: median, p05: median - 2, p25: median - 1, median, p75: median + 1, p95: median + 2 };
  return {
    status: quality === "degraded" ? "degraded" : "ok",
    forecastVersion: "bodycast-forecast-v1",
    modelVersion: episode.modelVersion,
    recoveryVersion: quality === "degraded" ? "bodycast-recovery-v3" : null,
    sourceFingerprint: "source",
    scenarioFingerprint: "scenario",
    initialStateQuality: quality,
    horizonDays: 30,
    scenarioProvenance: { mode: "fixed", nutrition: "fixed", activity: "fixed-scheduled",
      donorEvidence: { donorDayCount: 0, source: "explicit-scenario", nutritionLogStandardDeviation: 0,
        macroCompositionLogStandardDeviation: 0, walkingLogStandardDeviation: 0 } },
    dates: [{ date: "2026-09-22", physiologicalBodyWeightKg: summary } as never],
    diagnostics: { seed: 17, generatedPathCount: pathCount, validPathCount: pathCount, invalidPathCount: 0,
      invalidPathReasons: {}, startingParticleCount: 1, startingParticleResampling: "none-single-state",
      uncertaintySources: { initialState: quality === "degraded", futureBehavior: false, measurement: false, modelParameters: false },
      ecfPolicy: "hold-ecf", ecfLimitation: null, latentPhysiologicalWeightOnly: true, current: true,
      numericalQuality: { classification: "standard", pathCount, recommendedMinimumPathCount: 512,
        pathCountAdequateForHorizon: true, uniqueStartingStateCount: 1, availableStartingStateCount: 1,
        outerQuantileRankStandardErrorProbability: 0.01, note: "test" } },
  };
}

describe("model target solver application service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getActive.mockResolvedValue(episode);
    mocks.getById.mockResolvedValue(episode);
    mocks.savedDay.mockResolvedValue({ date: "2026-08-23" });
    mocks.prepare.mockResolvedValue({ run: mocks.forecast });
    mocks.forecast.mockImplementation(async (input: { scenario: typeof scenarioTemplate; config: { pathCount: number } }) => {
      const forecast = forecastResult(input.scenario.schedule.defaultDay.nutrition.caloriesKcal, input.config.pathCount);
      return { result: forecast, initialPhysiologicalBodyWeightKg: 85,
        terminalPhysiologicalBodyWeightSamplesKg: Array.from({ length: input.config.pathCount },
          () => forecast.dates.at(-1)!.physiologicalBodyWeightKg.median) };
    });
  });

  it("converts the local goal date to a 30-day horizon and uses search/final path counts", async () => {
    const result = await solveModelEpisodeTarget({ profileId: 1, ...request, now }, {} as never);
    expect(mocks.repositoryConstructor).toHaveBeenCalledWith(1, {}, expect.any(Function));
    expect(result.status).toBe("solved");
    expect("goal" in result && result.goal.horizonDays).toBe(30);
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
    expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ profileId: 1, seed: 17, horizonDays: 30 }), {});
    expect(mocks.forecast.mock.calls.some(([input]) => input.config.pathCount === 8)).toBe(true);
    expect(mocks.forecast.mock.calls.at(-1)![0].config.pathCount).toBe(32);
  });

  it.each([
    ["2026-08-23", 30],
    ["2026-08-22", 31],
    ["2026-08-17", 36],
  ])("counts the horizon from the latest saved day %s", async (savedDate, horizonDays) => {
    mocks.savedDay.mockResolvedValue({ date: savedDate });
    const result = await solveModelEpisodeTarget({ profileId: 1, ...request, now }, {} as never);
    // The latest completed day is 2026-08-23; the forecast starts after the saved day and ends on the goal date.
    expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ horizonDays }), {});
    expect("goal" in result && result.goal.horizonDays).toBe(horizonDays);
  });

  it("still refuses a goal date that is not after the latest completed day", async () => {
    mocks.savedDay.mockResolvedValue({ date: "2026-08-17" });
    await expect(solveModelEpisodeTarget({
      profileId: 1, ...request, goal: { ...request.goal, goalDate: "2026-08-23" }, now,
    }, {} as never)).rejects.toThrow(RangeError);
  });

  it("retains degraded starting-state provenance", async () => {
    mocks.forecast.mockImplementation(async (input: { scenario: typeof scenarioTemplate; config: { pathCount: number } }) => {
      const forecast = forecastResult(input.scenario.schedule.defaultDay.nutrition.caloriesKcal, input.config.pathCount, "degraded");
      return { result: forecast, initialPhysiologicalBodyWeightKg: 85,
        terminalPhysiologicalBodyWeightSamplesKg: Array.from({ length: input.config.pathCount },
          () => forecast.dates.at(-1)!.physiologicalBodyWeightKg.median) };
    });
    const result = await solveModelEpisodeTarget({ profileId: 1, ...request, now }, {} as never);
    expect("quality" in result && result.quality.initialStateQuality).toBe("degraded");
    expect("recoveryVersion" in result && result.recoveryVersion).toBe("bodycast-recovery-v3");
  });

  it("reports growing progress and passes the stop signal to every forecast", async () => {
    const signal = new AbortController().signal;
    const progress: number[] = [];
    await solveModelEpisodeTarget({ profileId: 1, ...request, now }, {} as never, {
      signal, onProgress: (fraction) => progress.push(fraction),
    });
    expect(progress).toHaveLength(mocks.forecast.mock.calls.length);
    expect(progress).toEqual([...progress].sort((left, right) => left - right));
    expect(progress[0]).toBeGreaterThan(0);
    expect(progress.at(-1)).toBeLessThan(1);
    expect(mocks.forecast.mock.calls.every(([, passed]) => passed === signal)).toBe(true);
  });

  it("propagates awaiting and does not invent a starting state", async () => {
    mocks.prepare.mockResolvedValue({ status: "initial-state-unavailable", initialStateQuality: "awaiting",
      reason: "stale recovery", modelVersion: episode.modelVersion, forecastVersion: "bodycast-forecast-v1", recoveryVersion: null });
    const result = await solveModelEpisodeTarget({ profileId: 1, ...request, now }, {} as never);
    expect(result).toMatchObject({ status: "initial-state-unavailable", initialStateQuality: "awaiting", reason: "stale recovery" });
  });

  it("rejects a non-future goal before evaluating Forecast", async () => {
    await expect(solveModelEpisodeTarget({ profileId: 1, ...request, goal: { ...request.goal, goalDate: "2026-08-23" }, now }, {} as never))
      .rejects.toThrow(/after/);
    expect(mocks.forecast).not.toHaveBeenCalled();
  });
});
