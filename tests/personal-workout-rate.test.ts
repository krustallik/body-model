import { describe, expect, it } from "vitest";
import { runForecast } from "@/modules/model-forecast/forecast-engine";
import { buildForecastRequest } from "@/modules/model-forecast/forecast-ui";
import { createForecastWorkoutEvent, type ForecastWorkoutEvent } from "@/modules/model-forecast/forecast-workout-scenario";
import type { ForecastBehaviorDay, ForecastScenario, RunForecastInput } from "@/modules/model-forecast/forecast.types";
import { personalWorkoutRates, withPersonalWorkoutRates } from "@/modules/model-forecast/personal-workout-rate";
import { DEFAULT_PLAN } from "@/modules/planning-scenario/planning-scenario";
import { persistedEpisodeFixture } from "./model-episode-fixtures";

const past = (type: string, minutes: number, kcal: number, source: string, isStale = false): ForecastWorkoutEvent => ({
  ...createForecastWorkoutEvent({ type, durationMinutes: minutes, activeEnergyKcal: 900 }),
  canonicalEnergyResolution: { currentKcal: kcal, currentSource: source, resolutionRevision: 1, isStale },
});
const day = (events: ForecastWorkoutEvent[]): ForecastBehaviorDay => ({
  nutrition: { caloriesKcal: 2_200, proteinG: 170, fatG: 70, carbsG: 230 },
  outsideWorkWalkingDistanceKm: 5, averageWalkingSpeedKmh: 5, strengthTrainingMinutes: 0, occupation: [],
  workoutActivity: { events },
});
const strength = () => past("Traditional Strength Training", 80, 240, "bodycast-strength-estimate");
const stairs = () => past("Stair Climbing", 20, 300, "bodycast-stepper-mechanical");

function burn(scenario: ForecastScenario): number {
  const episode = persistedEpisodeFixture("2026-08-22");
  const result = runForecast({
    seed: 1, startDate: "2026-08-24", horizonDays: 7, modelVersion: episode.modelVersion, recoveryVersion: null,
    sourceFingerprint: "s", scenarioFingerprint: "c", initialStateQuality: "deterministic",
    initialParticles: [{ state: episode.initialState, weight: 1 }], parameters: episode.simulatorParameters,
    personalization: { personalOffsetKcalPerDay: 0, activityCalibration: 1 }, ecfPolicy: "hold-ecf", scenario,
    reliableDonorDays: [], variabilityEvidence: { donorDayCount: 0, source: "explicit-scenario",
      nutritionLogStandardDeviation: 0, macroCompositionLogStandardDeviation: 0, walkingLogStandardDeviation: 0 },
    config: { pathCount: 1 },
  } satisfies RunForecastInput);
  return result.dates.reduce((sum, date) => sum + date.tdeeKcalPerDay.median, 0) / result.dates.length;
}

describe("personal workout rate", () => {
  it("uses the energy the history resolved, not the watch value", () => {
    expect(personalWorkoutRates([day([strength(), stairs()]), day([strength(), stairs()]), day([strength(), stairs()])]))
      .toEqual({ "traditional-strength-training": 3, "stair-climbing": 15 });
  });

  it("needs three usable workouts of a kind", () => {
    const stale = past("Stair Climbing", 20, 300, "bodycast-stepper-mechanical", true);
    expect(personalWorkoutRates([day([strength(), strength(), stairs(), stairs(), stale])])).toEqual({});
  });

  it("makes planned stepper minutes burn energy", () => {
    const plan = { ...DEFAULT_PLAN, strengthDaysPerWeek: 0, otherTrainingDaysPerWeek: 7, otherTrainingMinutes: 20 };
    const { scenario } = buildForecastRequest("fixed", 7, plan, "2026-08-24");
    const without = burn(scenario as ForecastScenario);
    const withRate = burn(withPersonalWorkoutRates(scenario as ForecastScenario, { "stair-climbing": 15 }));
    expect(withRate - without).toBeGreaterThan(280);
    expect(withRate - without).toBeLessThan(320);
  });

  it("forecasts the same burn for a repeated past day as the history has for it", () => {
    const watch = createForecastWorkoutEvent({ type: "Traditional Strength Training", durationMinutes: 80, activeEnergyKcal: 900 });
    const schedule = (event: ForecastWorkoutEvent): ForecastScenario => ({ mode: "fixed", schedule: { defaultDay: day([event]) } });
    // 900 kcal on the watch against 240 resolved; the small rest is the body adapting over the week.
    const difference = burn(schedule(watch)) - burn(schedule(strength()));
    expect(difference).toBeGreaterThan(650);
    expect(difference).toBeLessThan(661);
  });

  it("leaves an explicit energy value and the recent-behavior scenario alone", () => {
    const scenario: ForecastScenario = { mode: "fixed", schedule: { defaultDay: day([
      createForecastWorkoutEvent({ type: "Stair Climbing", durationMinutes: 20, activeEnergyKcal: 111 }),
    ]) } };
    expect(withPersonalWorkoutRates(scenario, { "stair-climbing": 15 })).toEqual(scenario);
    const recent: ForecastScenario = { mode: "recent-behavior" };
    expect(withPersonalWorkoutRates(recent, { "stair-climbing": 15 })).toBe(recent);
  });
});
