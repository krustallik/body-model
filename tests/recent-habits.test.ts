import { describe, expect, it } from "vitest";
import type { ForecastBehaviorDay } from "@/modules/model-forecast/forecast.types";
import { RECENT_HABITS_MIN_DAYS, summarizeRecentHabits } from "@/modules/model-forecast/recent-habits";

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

describe("summarizeRecentHabits", () => {
  it("suggests nothing below the minimum number of complete days", () => {
    const result = summarizeRecentHabits(Array.from({ length: RECENT_HABITS_MIN_DAYS - 1 }, () => day()));
    expect(result).toEqual({ status: "insufficient", eligibleDays: RECENT_HABITS_MIN_DAYS - 1, windowDays: 14 });
  });

  it("uses the median so one overeating or unlogged-looking day does not move the plan", () => {
    const days = [...Array.from({ length: 9 }, () => day({ kcal: 2000, steps: 8000 })), day({ kcal: 5200, steps: 30_000 })];
    const result = summarizeRecentHabits(days);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.plan.caloriesKcal).toBe(2000);
    expect(result.plan.averageStepsPerDay).toBe(8000);
  });

  it("turns training and work counts into a weekly rate and medians the durations", () => {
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
    expect(result.plan.strengthTrainingMinutes).toBe(78);
    expect(result.plan.otherTrainingDaysPerWeek).toBe(1);
    expect(result.plan.otherTrainingMinutes).toBe(40);
    expect(result.plan.plannedWork).toBe(true);
    expect(result.plan.workDaysPerWeek).toBe(2);
    expect(result.plan.workCategory).toBe("manualLight");
    expect(result.plan.shiftHours).toBe(8);
    expect(result.plan.breakHours).toBe(0.5);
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
    expect(result.plan).toMatchObject({ strengthDaysPerWeek: 0, strengthTrainingMinutes: 0, otherTrainingDaysPerWeek: 0, plannedWork: false, workDaysPerWeek: 0 });
  });
});
