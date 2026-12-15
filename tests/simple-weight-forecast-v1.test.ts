import { describe, expect, it } from "vitest";
import {
  averageLoggedIntake,
  completedAgeYears,
  projectSimpleWeight,
  simpleWeightForecastStatus,
  weighInIsCurrent,
  SIMPLE_WEIGHT_FORECAST_VERSION,
} from "@/model/simple-weight-forecast/simple-weight-forecast-v1";

describe("simple weight forecast v1", () => {
  it("names its version so a later formula change ships as a new version", () => {
    expect(SIMPLE_WEIGHT_FORECAST_VERSION).toBe("simple-weight-forecast-v1");
  });

  it("uses Mifflin–St Jeor resting energy times the general activity factor", () => {
    const projection = projectSimpleWeight({
      sex: "male", ageYears: 30, heightCm: 180, startWeightKg: 80, averageIntakeKcal: 2000, horizonDays: 7,
    });
    // 10*80 + 6.25*180 - 5*30 + 5 = 1780 kcal resting; 1780 * 1.4 = 2492 kcal total.
    expect(projection.dailyEnergyKcalAtStart).toBe(2492);
  });

  it("loses weight on a deficit and gains on a surplus, by about the energy-balance rule", () => {
    const deficit = projectSimpleWeight({ sex: "male", ageYears: 30, heightCm: 180, startWeightKg: 80, averageIntakeKcal: 2000, horizonDays: 28 });
    const surplus = projectSimpleWeight({ sex: "male", ageYears: 30, heightCm: 180, startWeightKg: 80, averageIntakeKcal: 3000, horizonDays: 28 });
    const lost = 80 - (deficit.points.at(-1)?.weightKg ?? 80);
    expect(lost).toBeGreaterThan(1.4);
    expect(lost).toBeLessThan(2.0);
    expect((surplus.points.at(-1)?.weightKg ?? 80)).toBeGreaterThan(80);
  });

  it("reports the day a target is first reached within the horizon, and null when it is not", () => {
    const reached = projectSimpleWeight({
      sex: "female", ageYears: 35, heightCm: 165, startWeightKg: 70, averageIntakeKcal: 1600, targetWeightKg: 68, horizonDays: 180,
    });
    expect(reached.targetReachedOnDayOffset).not.toBeNull();
    expect(reached.targetReachedOnDayOffset!).toBeGreaterThan(0);

    const unreachable = projectSimpleWeight({
      sex: "female", ageYears: 35, heightCm: 165, startWeightKg: 70, averageIntakeKcal: 1600, targetWeightKg: 60, horizonDays: 30,
    });
    expect(unreachable.targetReachedOnDayOffset).toBeNull();
  });

  it("stops and says so instead of projecting an out-of-range weight", () => {
    const projection = projectSimpleWeight({
      sex: "male", ageYears: 40, heightCm: 180, startWeightKg: 35, averageIntakeKcal: 200, horizonDays: 180,
    });
    expect(projection.stoppedOutOfRange).toBe(true);
  });

  it("counts a weigh-in as current within 14 days only", () => {
    expect(weighInIsCurrent("2026-12-01", "2026-12-15")).toBe(true);
    expect(weighInIsCurrent("2026-12-01", "2026-12-16")).toBe(false);
    expect(weighInIsCurrent(null, "2026-12-15")).toBe(false);
  });

  it("averages only logged days inside the window and needs at least seven of them", () => {
    const days = Array.from({ length: 7 }, (_, index) => ({ date: `2026-12-${String(9 + index).padStart(2, "0")}`, kcal: 2000 }));
    expect(averageLoggedIntake(days, "2026-12-15")).toBe(2000);
    expect(averageLoggedIntake(days.slice(0, 6), "2026-12-15")).toBeNull();
    expect(averageLoggedIntake([...days, { date: "2026-11-01", kcal: 5000 }], "2026-12-15")).toBe(2000);
  });

  it("names the first missing input in a fixed order", () => {
    const base = { profileComplete: true, nutritionOn: true, latestWeighInDate: "2026-12-14", averageIntakeKcal: 2000, asOfDate: "2026-12-15" };
    expect(simpleWeightForecastStatus({ ...base, profileComplete: false })).toEqual({ status: "blocked", reason: "profile_required" });
    expect(simpleWeightForecastStatus({ ...base, nutritionOn: false })).toEqual({ status: "blocked", reason: "nutrition_off" });
    expect(simpleWeightForecastStatus({ ...base, latestWeighInDate: "2026-11-01" })).toEqual({ status: "blocked", reason: "weigh_in_required" });
    expect(simpleWeightForecastStatus({ ...base, averageIntakeKcal: null })).toEqual({ status: "blocked", reason: "intake_required" });
    expect(simpleWeightForecastStatus(base)).toEqual({ status: "ok" });
  });

  it("computes completed age at a date and returns null without a date of birth", () => {
    expect(completedAgeYears("1990-05-10", "2026-12-15")).toBe(36);
    expect(completedAgeYears("1990-12-16", "2026-12-15")).toBe(35);
    expect(completedAgeYears(null, "2026-12-15")).toBeNull();
  });
});
