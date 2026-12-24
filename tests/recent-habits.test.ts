import { describe, expect, it } from "vitest";
import type { ForecastBehaviorDay } from "@/modules/model-forecast/forecast.types";
import {
  newestCompleteDays,
  RECENT_HABITS_MIN_DAYS,
  RECENT_HABITS_WINDOW_DAYS,
  recentIntake,
  recentWindowSpanDays,
  summarizeRecentHabits,
} from "@/modules/model-forecast/recent-habits";

function day(overrides: Partial<ForecastBehaviorDay> & { kcal?: number; steps?: number } = {}): ForecastBehaviorDay {
  const { kcal = 2000, steps = 8_000, ...rest } = overrides;
  return {
    nutrition: { caloriesKcal: kcal, proteinG: 150, fatG: 70, carbsG: 200 },
    outsideWorkWalkingDistanceKm: steps * 0.00075,
    averageWalkingSpeedKmh: 5,
    strengthTrainingMinutes: 0,
    occupation: [],
    workoutFeedObserved: true,
    ...rest,
  };
}
const strengthEvent = (minutes: number) => ({
  type: "Traditional Strength Training", canonicalType: "Traditional Strength Training" as const,
  classification: "traditional-strength-training" as const,
  startAt: "2026-12-01T17:00:00.000Z", endAt: "2026-12-01T18:00:00.000Z",
  durationMinutes: minutes, activeEnergyKcal: null, energyProvenance: "strength-met-fallback" as const,
});
const otherEvent = (minutes: number) => ({
  ...strengthEvent(minutes), type: "Stair Climbing", canonicalType: "Stair Climbing" as const, classification: "stair-climbing" as const,
});

describe("recent habits window", () => {
  it("keeps the newest complete days first and caps them at the window size", () => {
    const donors = Array.from({ length: 20 }, (_, index) => ({ date: `2026-12-${String(index + 1).padStart(2, "0")}` }));
    const picked = newestCompleteDays(donors);
    expect(picked).toHaveLength(RECENT_HABITS_WINDOW_DAYS);
    expect(picked[0]!.date).toBe("2026-12-20");
    expect(picked[picked.length - 1]!.date).toBe("2026-12-07");
  });

  it("takes exactly the window size of complete days, reaching back past skipped days", () => {
    // Incomplete days never reach this list, so the 14 complete days can start well before the calendar window.
    const complete = ["2026-12-11", "2026-12-10", "2026-12-09", "2026-12-08", "2026-12-07", "2026-12-06", "2026-12-05",
      "2026-12-04", "2026-12-03", "2026-12-02", "2026-12-01", "2026-11-30", "2026-11-29", "2026-11-28", "2026-11-27"]
      .map((date) => ({ date }));
    const picked = newestCompleteDays(complete);
    expect(picked).toHaveLength(14);
    expect(picked[13]!.date).toBe("2026-11-28");
    expect(recentWindowSpanDays(picked[13]!.date, "2026-12-11")).toBe(14);
  });

  it("reports the calendar span of the window, counting skipped days inside it", () => {
    // Oldest used day 2026-11-28 through latest completed 2026-12-11 is 14 calendar days including both ends.
    expect(recentWindowSpanDays("2026-11-28", "2026-12-11")).toBe(14);
    // Two skipped days inside the span widen it: 16 calendar days.
    expect(recentWindowSpanDays("2026-11-26", "2026-12-11")).toBe(16);
  });
});

describe("summarizeRecentHabits", () => {
  it("suggests nothing below the minimum number of complete days", () => {
    const result = summarizeRecentHabits(Array.from({ length: RECENT_HABITS_MIN_DAYS - 1 }, () => day()));
    expect(result).toEqual({ status: "insufficient", eligibleDays: RECENT_HABITS_MIN_DAYS - 1, windowDays: 14 });
  });

  it("averages the complete days so food and steps reflect the whole window", () => {
    const days = [...Array.from({ length: 9 }, () => day({ kcal: 2000, steps: 8000 })), day({ kcal: 5200, steps: 30_000 })];
    const result = summarizeRecentHabits(days);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.plan.caloriesKcal).toBe(2320);
    expect(result.plan.averageStepsPerDay).toBe(10_200);
  });

  it("averages training and work durations and turns counts into a weekly rate", () => {
    const strength = (minutes: number) => day({ workoutActivity: { events: [strengthEvent(minutes)] } });
    const worked = day({ occupation: [{ category: "manualLight", durationHours: 8, breakDurationHours: 0.5, workWalkingDistanceKm: null, averageWalkingSpeedKmh: null }] });
    const days = [
      strength(60), strength(90), strength(75), strength(80),
      day({ workoutActivity: { events: [otherEvent(30)] } }), day({ workoutActivity: { events: [otherEvent(50)] } }),
      worked, worked, worked, worked,
      day(), day(), day(), day(),
    ];
    const result = summarizeRecentHabits(days);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.eligibleDays).toBe(14);
    expect(result.plan.strengthDaysPerWeek).toBe(2);
    expect(result.plan.strengthTrainingMinutes).toBe(76);
    expect(result.plan.otherTrainingDaysPerWeek).toBe(1);
    expect(result.plan.otherTrainingMinutes).toBe(40);
    expect(result.plan.plannedWork).toBe(true);
    expect(result.plan.workDaysPerWeek).toBe(2);
    expect(result.plan.workCategory).toBe("manualLight");
    expect(result.plan.shiftHours).toBe(8);
    expect(result.plan.breakHours).toBe(0.5);
  });

  it("takes food from the short window and movement, training and work from the long one", () => {
    const recent = Array.from({ length: 14 }, () => day({ kcal: 2500, steps: 4_000 }));
    const older = Array.from({ length: 28 }, () => day({ kcal: 1800, steps: 10_000, workoutActivity: { events: [strengthEvent(60)] } }));
    const result = summarizeRecentHabits(recent, 14, [...recent, ...older]);
    if (result.status !== "ok") throw new Error("expected a plan");
    expect(result).toMatchObject({ eligibleDays: 14, activityDays: 42 });
    expect(result.plan).toMatchObject({ caloriesKcal: 2500, averageStepsPerDay: 8_000, strengthDaysPerWeek: 5, strengthTrainingMinutes: 60 });
  });

  it("splits what was eaten into weekdays and weekends", () => {
    // 2026-12-18 is a Friday.
    expect(recentIntake([
      { date: "2026-12-18", caloriesKcal: 2000 }, { date: "2026-12-19", caloriesKcal: 3000 }, { date: "2026-12-20", caloriesKcal: 2800 },
    ])).toEqual({ days: 3, averageKcal: 2600, weekdayKcal: 2000, weekendKcal: 2900 });
    expect(recentIntake([{ date: "2026-12-18", caloriesKcal: 2000 }])).toMatchObject({ weekendKcal: null });
    expect(recentIntake([])).toBeUndefined();
  });

  it("reads strength minutes from the daily total when no workout events exist", () => {
    const days = [
      ...Array.from({ length: 4 }, (_, index) => day({ strengthTrainingMinutes: [60, 90][index % 2]! })),
      ...Array.from({ length: 6 }, () => day()),
    ];
    const result = summarizeRecentHabits(days);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.plan.strengthDaysPerWeek).toBe(3);
    expect(result.plan.strengthTrainingMinutes).toBe(75);
  });

  it("reports no work and no training when none happened", () => {
    const result = summarizeRecentHabits(Array.from({ length: 10 }, () => day()));
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.plan).toMatchObject({ strengthDaysPerWeek: 0, strengthTrainingMinutes: 0, otherTrainingDaysPerWeek: 0, plannedWork: false });
    // A value the saved-settings check accepts; it has no effect while plannedWork is off.
    expect(result.plan.workDaysPerWeek).toBeGreaterThanOrEqual(1);
  });
});
