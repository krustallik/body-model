import { describe, expect, it } from "vitest";
import { missingPhysiologicalTransitionFields, simulateDays } from "@/model/physiological-simulator";
import { calculateEpisodeHistory, type InBodyStateAnchor } from "@/modules/model-episodes/episode-calculation";
import { upgradeEpisodeToCurrentModel } from "@/modules/model-episodes/episode-model-upgrade";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import type { BuiltSimulationDay, PersistedEpisode } from "@/modules/model-episodes/model-episode.types";
import { bridgeScaleFitGaps } from "@/modules/model-episodes/scale-fit-gap-bridge";
import { buildSimulationDays } from "@/modules/model-episodes/simulation-input-builder";
import { projectReliableForecastBehaviorDay } from "@/modules/model-forecast/model-forecast.service";
import { persistedEpisodeFixture, sourceDay } from "./model-episode-fixtures";

const START = "2026-01-01";
const episode: PersistedEpisode = persistedEpisodeFixture(START);
const date = (index: number) => addCalendarDays(START, index);

/**
 * Made-up history: the same day every day, with weigh-ins that follow the model itself.
 * `eaten` is what was really eaten; `hidden` days have no food record.
 */
function history(input: {
  count: number;
  hidden?: readonly number[];
  extraKcal?: number;
  weighInsAfterGap?: number;
  stepsOnly?: boolean;
}): BuiltSimulationDay[] {
  const hidden = new Set(input.hidden ?? []);
  const lastHidden = Math.max(-1, ...hidden);
  const eaten = Array.from({ length: input.count }, (_, index) => (
    2_500 + (hidden.has(index) ? input.extraKcal ?? 0 : 0)
  ));
  const source = (index: number, weightKg: number | null, known: boolean) => {
    const factor = eaten[index]! / 2_500;
    return sourceDay(date(index), {
      weightKg,
      bodyFatPercent: null,
      workoutFeedObserved: true,
      caloriesKcal: known ? eaten[index]! : null,
      proteinG: known ? 150 * factor : null,
      fatG: known ? 75 * factor : null,
      carbsG: known ? 250 * factor : null,
      ...(input.stepsOnly || known ? {} : { walkingDistanceKm: null, averageWalkingSpeedKmh: null }),
    });
  };
  const build = (days: ReturnType<typeof source>[]) => buildSimulationDays({
    from: START,
    to: date(input.count - 1),
    sources: { days, snapshots: [], workIntervals: [], workouts: [] },
    baselineNutritionFallback: episode.baselineNutritionFallback,
    nutritionGapPolicy: { maxBridgeDays: 7 },
    modelVersion: episode.modelVersion,
    timeZone: episode.timezone,
  });
  const truth = simulateDays({
    initialState: episode.initialState,
    parameters: episode.simulatorParameters,
    days: build(Array.from({ length: input.count }, (_, index) => source(index, null, true))).map((day) => day.input),
    options: { ecfPolicy: episode.ecfPolicy },
  });
  const weights = truth.map((result, index) => {
    if (result.status !== "complete") throw new Error(`truth day ${result.date} is incomplete`);
    const gut = index === 0 ? 0 : 0.2 * (eaten[index - 1]! - 2_500) / 1_000;
    return result.calculations.startWeightKg + gut;
  });
  let weighInsAfter = 0;
  return build(Array.from({ length: input.count }, (_, index) => {
    const limited = input.weighInsAfterGap !== undefined && lastHidden >= 0 && index > lastHidden;
    const weigh = !limited || (weighInsAfter += 1) <= input.weighInsAfterGap!;
    return source(index, weigh ? weights[index]! : null, !hidden.has(index));
  }));
}

const range = (from: number, length: number) => Array.from({ length }, (_, offset) => from + offset);
const complete = (day: BuiltSimulationDay) => (
  missingPhysiologicalTransitionFields(day.input, episode.ecfPolicy).length === 0
);
const adjustment = (day: BuiltSimulationDay) => day.sourceQuality.scaleFitGap?.adjustmentKcal ?? 0;

describe("scale-fit gap bridge", () => {
  it.each([1, 7, 8, 10, 30])("fills a %i-day gap so that the model does not stop", (length) => {
    const days = history({ count: 30 + length + 10, hidden: range(30, length) });
    const bridged = bridgeScaleFitGaps(days, episode);
    expect(bridged.every(complete)).toBe(true);
    for (const day of bridged.slice(30, 30 + length)) {
      expect(day.sourceQuality.nutrition.source).not.toBe("observed");
      expect(day.input.caloriesKcal).toBeGreaterThan(2_200);
      expect(day.input.caloriesKcal).toBeLessThan(2_800);
      expect(projectReliableForecastBehaviorDay(day)).toBeNull();
    }
    const calculation = calculateEpisodeHistory({ episode, days });
    expect(calculation.continuityStatus).toBe("resolved");
    expect(calculation.dailyStates).toHaveLength(days.length);
    expect(calculation.dailyStates.slice(30, 30 + length).every((state) => (
      state.status === "complete" && state.dataQuality === "estimated"
    ))).toBe(true);
    expect(calculation.dailyStates.slice(30 + length).every((state) => state.status === "complete")).toBe(true);
  });

  it("leaves a gap longer than a month, or one with too little history, as it was", () => {
    const long = history({ count: 72, hidden: range(30, 31) });
    expect(bridgeScaleFitGaps(long, episode).slice(30, 61).some(complete)).toBe(false);
    const early = history({ count: 30, hidden: range(10, 10) });
    expect(bridgeScaleFitGaps(early, episode).slice(10, 20).some(complete)).toBe(false);
  });

  it("moves the food of a feast day towards what the scale shows, from three weigh-ins on", () => {
    for (const weighIns of [0, 2]) {
      const bridged = bridgeScaleFitGaps(
        history({ count: 45, hidden: [30], extraKcal: 3_000, weighInsAfterGap: weighIns }), episode,
      );
      expect(adjustment(bridged[30]!)).toBe(0);
      expect(bridged[30]!.sourceQuality.scaleFitGap).toBeUndefined();
    }
    const feast = bridgeScaleFitGaps(history({ count: 45, hidden: [30], extraKcal: 3_000 }), episode);
    expect(adjustment(feast[30]!)).toBeGreaterThan(1_000);
    expect(feast[30]!.sourceQuality.scaleFitGap).toMatchObject({ gapLength: 1, weighInCount: 7 });
    const usual = bridgeScaleFitGaps(history({ count: 45, hidden: [30] }), episode);
    expect(Math.abs(adjustment(usual[30]!))).toBeLessThan(150);
  });

  it("recovers extra food over a long pause and freezes it a week after the pause", () => {
    const days = history({ count: 70, hidden: range(30, 10), extraKcal: 1_000 });
    const bridged = bridgeScaleFitGaps(days, episode);
    expect(bridged[30]!.input.caloriesKcal).toBeGreaterThan(3_200);
    const shorter = bridgeScaleFitGaps(days.slice(0, 47), episode);
    expect(shorter[30]!.input.caloriesKcal).toBeCloseTo(bridged[30]!.input.caloriesKcal!, 6);
  });

  it("keeps recorded steps when only the food is missing", () => {
    const days = history({ count: 45, hidden: range(30, 10), stepsOnly: true });
    days[34]!.input.outsideWorkWalkingDistanceKm = 12;
    expect(bridgeScaleFitGaps(days, episode)[34]!.input.outsideWorkWalkingDistanceKm).toBe(12);
  });

  it("handles two pauses", () => {
    const days = history({ count: 70, hidden: [...range(30, 9), ...range(48, 12)] });
    expect(bridgeScaleFitGaps(days, episode).every(complete)).toBe(true);
    expect(calculateEpisodeHistory({ episode, days }).continuityStatus).toBe("resolved");
  });

  it("carries an InBody report from before the pause through it", () => {
    const days = history({ count: 50, hidden: range(30, 10) });
    const anchor: InBodyStateAnchor = {
      measurementId: 1, measuredOn: date(20), deviceModel: "test", weightKg: 80, fatMassKg: 16,
      extracellularWaterL: null,
    };
    const calculation = calculateEpisodeHistory({ episode, days, inBodyAnchors: [anchor] });
    expect(calculation.continuityStatus).toBe("resolved");
    expect(calculation.dailyStates.every((state) => state.status === "complete")).toBe(true);
  });

  it("does not calibrate on filled days", () => {
    const days = history({ count: 60, hidden: range(30, 10) });
    const calculation = calculateEpisodeHistory({ episode, days });
    expect(calculation.calibrationNutritionDiagnostics.calibrationEligibleObservedDays).toBe(50);
    expect(calculation.calibrationNutritionDiagnostics.calibrationExcludedDependentDays).toBe(10);
  });

  it("shifts an empty day by the person's mark, as a share of their usual day", () => {
    const days = history({ count: 45, hidden: [30], weighInsAfterGap: 0 });
    const marked = days.map((day, index) => (index === 30
      ? { ...day, sourceQuality: { ...day.sourceQuality, intakeMark: "more" as const } }
      : day));
    const usual = bridgeScaleFitGaps(days, episode)[30]!.input;
    const more = bridgeScaleFitGaps(marked, episode)[30]!;
    expect(more.input.caloriesKcal).toBeCloseTo(usual.caloriesKcal! * 1.35, 6);
    expect(more.input.proteinG).toBeCloseTo(usual.proteinG! * 1.35, 6);
    expect(more.sourceQuality.scaleFitGap).toBeDefined();
    const recorded = days.map((day, index) => (index === 29
      ? { ...day, sourceQuality: { ...day.sourceQuality, intakeMark: "much-more" as const } }
      : day));
    expect(bridgeScaleFitGaps(recorded, episode)[29]!.input.caloriesKcal).toBe(2_500);
  });

  it("changes nothing for an episode that is still on v7", () => {
    const days = history({ count: 50, hidden: range(30, 10) });
    const bridged = bridgeScaleFitGaps(days, { ...episode, modelVersion: "bodycast-physiology-v7" });
    expect(bridged).toEqual(days);
  });
});

describe("in-place model upgrade", () => {
  it("carries a v7 episode to v8 and leaves older and staged versions alone", () => {
    const v7 = { ...episode, modelVersion: "bodycast-physiology-v7" };
    expect(upgradeEpisodeToCurrentModel(v7)).toMatchObject({
      id: v7.id, startDate: v7.startDate, modelVersion: "bodycast-physiology-v8",
      simulatorParameters: { walkingBands: "v2" },
    });
    expect(upgradeEpisodeToCurrentModel(v7).simulatorParameters.rmrParameters)
      .toEqual(v7.simulatorParameters.rmrParameters);
    for (const modelVersion of ["bodycast-physiology-v5", "bodycast-physiology-v7+selection-v1"]) {
      expect(upgradeEpisodeToCurrentModel({ ...episode, modelVersion }).modelVersion).toBe(modelVersion);
    }
  });
});
