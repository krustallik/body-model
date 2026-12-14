import { describe, expect, it } from "vitest";
import {
  emptyHeartRateDay,
  maskChartDayForPreferences,
  maskDashboardForPreferences,
  maskDayForPreferences,
  maskSleepSummary,
} from "@/modules/days/health-preferences-mask";
import type { DashboardDto } from "@/modules/days/dashboard.types";
import type { DailyMetricDto, NightlySleepSummaryDto } from "@/modules/days/day.types";
import type { HistoryChartDay } from "@/modules/days/history-chart-data";

const allOn = { heartRate: true, restingHeartRate: true, sleepDuration: true, sleepPhases: true, walkingDistance: true };
const sleep = {
  sleepDate: "2026-12-10", totalSleepMinutes: 420, timeInBedMinutes: 450, awakeMinutes: 20, coreMinutes: 250,
  deepMinutes: 80, remMinutes: 90, unspecifiedSleepMinutes: 0,
  segments: [{ startAt: "a", endAt: "b", state: "deep", rawState: "x" }],
} as unknown as NightlySleepSummaryDto;
const day = {
  date: "2026-12-10", weightKg: 80, steps: 9000, walkingDistanceKm: 6, sleepMinutes: 420, sleep,
  restingHeartRateBpm: 55,
  restingHeartRate: { sampleCount: 1, minBpm: 55, maxBpm: 55, avgBpm: 55, latestBpm: 55, latestTimestamp: "t", samples: [{ timestamp: "t", bpm: 55 }] },
} as unknown as DailyMetricDto;

describe("health preference masking", () => {
  it("keeps everything when all switches are on", () => {
    expect(maskDayForPreferences(day, allOn)).toEqual(day);
    expect(maskSleepSummary(sleep, allOn)).toBe(sleep);
  });

  it("hides sleep, resting heart rate and measured distance but keeps the mandatory fields", () => {
    const masked = maskDayForPreferences(day, { heartRate: false, restingHeartRate: false, sleepDuration: false, sleepPhases: false, walkingDistance: false });
    expect(masked).toMatchObject({
      weightKg: 80, steps: 9000, walkingDistanceKm: null, sleepMinutes: null, sleep: null, restingHeartRateBpm: null,
    });
    expect(masked.restingHeartRate).toMatchObject({ sampleCount: 0, latestBpm: null, samples: [] });
    expect(day.sleepMinutes).toBe(420);
  });

  it("hides the day heart rate when heart rate is off and keeps resting heart rate when only it is on", () => {
    const withHeartRate = { ...day, heartRate: { sampleCount: 2, minBpm: 60, maxBpm: 90, avgBpm: 75, latestBpm: 90, latestTimestamp: "t", samples: [{ timestamp: "t", bpm: 90 }] } } as unknown as DailyMetricDto;
    expect(maskDayForPreferences(withHeartRate, allOn).heartRate).toMatchObject({ sampleCount: 2 });
    const masked = maskDayForPreferences(withHeartRate, { ...allOn, heartRate: false, restingHeartRate: false });
    expect(masked.heartRate).toMatchObject({ sampleCount: 0, latestBpm: null, samples: [] });
    expect(masked.restingHeartRateBpm).toBeNull();
    expect(maskDayForPreferences(withHeartRate, { ...allOn, restingHeartRate: false }).heartRate).toMatchObject({ sampleCount: 2 });
    expect(emptyHeartRateDay()).toMatchObject({ sampleCount: 0, samples: [] });
  });

  it("keeps sleep duration but removes the phases when only phases are off", () => {
    const masked = maskSleepSummary(sleep, { ...allOn, sleepPhases: false });
    expect(masked).toMatchObject({ totalSleepMinutes: 420, timeInBedMinutes: 450, deepMinutes: 0, remMinutes: 0, segments: [] });
  });

  it("masks chart rows and the dashboard", () => {
    const chart = { date: "d", weightKg: 1, bodyFatPercent: null, caloriesKcal: null, proteinG: null, fatG: null, carbsG: null, steps: 1,
      walkingDistanceKm: 3, sleepMinutes: 400, restingHeartRateLatest: 52, totalWorkoutMinutes: 0, workoutEventCount: 0 } as HistoryChartDay;
    expect(maskChartDayForPreferences(chart, { ...allOn, sleepDuration: false, restingHeartRate: false }))
      .toMatchObject({ sleepMinutes: null, restingHeartRateLatest: null, walkingDistanceKm: 3, steps: 1 });
    const dashboard = { today: day, recentDays: [day], restingHeartRate: { latestBpm: 55, timestamp: "t" }, sleep } as unknown as DashboardDto;
    const masked = maskDashboardForPreferences(dashboard, { ...allOn, sleepDuration: false, restingHeartRate: false });
    expect(masked.sleep).toBeNull();
    expect(masked.restingHeartRate).toEqual({ latestBpm: null, timestamp: null });
    expect(masked.recentDays[0]).toMatchObject({ sleepMinutes: null, restingHeartRateBpm: null });
    expect(masked.today).toMatchObject({ sleepMinutes: null });
  });
});
