import { describe, expect, it } from "vitest";
import {
  buildCalibratedBodyFatSparkline,
  buildDashboardSparkline,
  computeDashboardMacroSplit,
  computeDashboardSleepVisual,
  dashboardRecentRows,
  dashboardTrainingMetricCaption,
  formatElapsedTimer,
  formatRelativeSyncLabel,
  resolveCenteredSparklineWindow,
  resolveDashboardBodyFatValue,
  resolveDashboardRestingHeartRateForDate,
  resolveDashboardSleepForDate,
} from "@/modules/days/dashboard-presentation";
import type { DashboardDto } from "@/modules/days/dashboard.types";
import { computePeriodAverages } from "@/app/history/history-period-summary";

function dashboard(overrides: Partial<DashboardDto> = {}): DashboardDto {
  return {
    today: null,
    todayTrainingDay: { date: "2026-09-24", eventCount: 0, durationMinutes: 0, hiddenEventCount: 0, events: [] },
    recentDays: [],
    recentTrainingDays: [],
    hasToday: false,
    lastSync: { at: null, status: null },
    restingHeartRate: { latestBpm: null, timestamp: null },
    sleep: null,
    ...overrides,
  };
}

describe("dashboard recent-day presentation", () => {
  it("includes diary-only event dates without inventing health measurements", () => {
    const rows = dashboardRecentRows(dashboard({
      recentTrainingDays: [{
        date: "2026-09-23",
        eventCount: 1,
        durationMinutes: null,
        hiddenEventCount: 0,
        events: [],
      }],
    }));

    expect(rows).toEqual([{
      date: "2026-09-23",
      weightKg: null,
      caloriesKcal: null,
      proteinG: null,
      steps: null,
      trainingDay: expect.objectContaining({ eventCount: 1, durationMinutes: null }),
    }]);
  });

  it("keeps an empty workout day on an existing health row without materializing zero rows", () => {
    const healthDay = {
      date: "2026-09-24",
      weightKg: 81,
      caloriesKcal: null,
      proteinG: 90,
      steps: null,
    } as DashboardDto["recentDays"][number];
    const rows = dashboardRecentRows(dashboard({
      recentDays: [healthDay],
      recentTrainingDays: [{
        date: "2026-09-24",
        eventCount: 0,
        durationMinutes: 0,
        hiddenEventCount: 0,
        events: [],
      }, {
        date: "2026-09-23",
        eventCount: 0,
        durationMinutes: 0,
        hiddenEventCount: 0,
        events: [],
      }],
    }));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ date: "2026-09-24", weightKg: 81, trainingDay: { eventCount: 0, durationMinutes: 0 } });
  });

  it("keeps unknown duration distinct from no event in both locales", () => {
    const fact = { date: "2026-09-24", eventCount: 1, durationMinutes: null, hiddenEventCount: 0, events: [] };
    expect(dashboardTrainingMetricCaption(fact, true)).toBe("Подій: 1 · тривалість невідома");
    expect(dashboardTrainingMetricCaption(fact, false)).toBe("Events: 1 · duration unknown");
    expect(dashboardTrainingMetricCaption({ ...fact, eventCount: 0, durationMinutes: 0 }, true)).toBe("хв");
  });

  it("builds chronological sparkline series with 7-day mean and delta for the selected date", () => {
    const days = [
      { date: "2026-09-24", weightKg: 81.4 },
      { date: "2026-09-22", weightKg: 82.0 },
      { date: "2026-09-23", weightKg: null },
    ] as DashboardDto["recentDays"];

    const summary = buildDashboardSparkline(days, "weightKg", "2026-09-24");
    expect(summary.points.map((p) => p.date)).toEqual(["2026-09-22", "2026-09-23", "2026-09-24"]);
    expect(summary.nonNullCount).toBe(2);
    expect(summary.average).toBe(81.7);
    expect(summary.deltaFromAverage).toBe(-0.3);
  });

  it("computes macro caloric split shares and returns null when macros are missing", () => {
    expect(computeDashboardMacroSplit(null, null, null)).toBeNull();
    expect(computeDashboardMacroSplit(150, 70, 200)).toEqual({
      proteinPct: 30,
      fatPct: 31,
      carbsPct: 39,
      totalMacroKcal: 2030,
    });
  });

  it("computes sleep efficiency and proportional phase segments", () => {
    const visual = computeDashboardSleepVisual({
      totalSleepMinutes: 420,
      timeInBedMinutes: 480,
      deepMinutes: 90,
      remMinutes: 100,
      awakeMinutes: 30,
    });
    expect(visual.efficiencyPercent).toBe(88);
    expect(visual.segments.map((segment) => segment.key)).toEqual(["deep", "rem", "light", "awake"]);
    const light = visual.segments.find((segment) => segment.key === "light");
    expect(light?.minutes).toBe(230);
    expect(computeDashboardSleepVisual(null)).toEqual({ efficiencyPercent: null, segments: [] });
  });

  it("formats relative sync labels and live elapsed timer cleanly", () => {
    const nowMs = Date.parse("2026-12-22T12:00:00.000Z");
    expect(formatRelativeSyncLabel("2026-12-22T11:59:30.000Z", nowMs, true)).toBe("щойно");
    expect(formatRelativeSyncLabel("2026-12-22T11:48:00.000Z", nowMs, true)).toBe("12 хв тому");
    expect(formatRelativeSyncLabel("2026-12-22T09:00:00.000Z", nowMs, false)).toBe("3h ago");
    expect(formatRelativeSyncLabel("2026-12-20T12:00:00.000Z", nowMs, false)).toBe("2d ago");
    expect(formatElapsedTimer("2026-12-22T11:25:10.000Z", nowMs)).toBe("34:50");
    expect(formatElapsedTimer("2026-12-22T10:15:05.000Z", nowMs)).toBe("1:44:55");
  });

  it("centers the 7-day sparkline window around selectedDate and clamps at today", () => {
    expect(resolveCenteredSparklineWindow("2026-12-22", "2026-12-22")).toEqual({ from: "2026-12-16", to: "2026-12-22" });
    expect(resolveCenteredSparklineWindow("2026-12-19", "2026-12-22")).toEqual({ from: "2026-12-16", to: "2026-12-22" });
    expect(resolveCenteredSparklineWindow("2026-12-18", "2026-12-22")).toEqual({ from: "2026-12-15", to: "2026-12-21" });
    expect(resolveCenteredSparklineWindow("2026-12-05", "2026-12-22")).toEqual({ from: "2026-12-02", to: "2026-12-08" });
  });

  it("emits all 7 calendar slots when windowRange is provided so missing days keep slot spacing", () => {
    const days = [
      { date: "2026-12-04", caloriesKcal: 2100 },
      { date: "2026-12-06", caloriesKcal: 2300 },
    ] as DashboardDto["recentDays"];
    const summary = buildDashboardSparkline(days, "caloriesKcal", "2026-12-05", {
      from: "2026-12-02",
      to: "2026-12-08",
      overscanDays: 2,
    });
    expect(summary.points).toHaveLength(7);
    expect(summary.extendedPoints).toHaveLength(11);
    expect(summary.extendedPoints?.[0]).toEqual({ date: "2026-11-30", value: null, slotIndex: -2, inWindow: false });
    expect(summary.extendedPoints?.[10]).toEqual({ date: "2026-12-10", value: null, slotIndex: 8, inWindow: false });
    expect(summary.points[2]).toEqual({ date: "2026-12-04", value: 2100 });
    expect(summary.points[3]).toEqual({ date: "2026-12-05", value: null });
    expect(summary.points[4]).toEqual({ date: "2026-12-06", value: 2300 });
    expect(summary.nonNullCount).toBe(2);
    expect(summary.average).toBe(2200);
    expect(summary.deltaFromAverage).toBeNull();
  });

  it("builds a 7-day InBody calibrated body fat sparkline across all calendar slots in the active window", () => {
    const series = new Map<string, number>([
      ["2026-12-10", 25.0], // outside window
      ["2026-12-18", 24.4],
      ["2026-12-20", 24.0],
      ["2026-12-21", 23.6],
    ]);
    const summary = buildCalibratedBodyFatSparkline(series, "2026-12-16", "2026-12-22", "2026-12-22");
    expect(summary.points).toHaveLength(7);
    expect(summary.points.filter((p) => p.value !== null).map((p) => p.date)).toEqual(["2026-12-18", "2026-12-20", "2026-12-21"]);
    expect(summary.average).toBe(24);
    expect(summary.deltaFromAverage).toBe(-0.4);
  });

  it("shows latest sleep/RHR fallback on today, but strict per-day data on specific past dates", () => {
    const latestSleep = {
      sleepDate: "2026-12-08",
      totalSleepMinutes: 536,
      timeInBedMinutes: 550,
      deepMinutes: 117,
      remMinutes: 132,
      awakeMinutes: 14,
    } as DashboardDto["sleep"];
    const dec07Sleep = {
      sleepDate: "2026-12-07",
      totalSleepMinutes: 420,
      timeInBedMinutes: 450,
      deepMinutes: 80,
      remMinutes: 90,
      awakeMinutes: 20,
    } as DashboardDto["sleep"];
    const dash = {
      sleep: latestSleep,
      restingHeartRate: { latestBpm: 52, timestamp: "2026-12-08T07:00:00.000Z" },
    };

    // Today with no own reading -> falls back to latest available
    expect(resolveDashboardSleepForDate(dash, null, "2026-12-22", true)?.sleepDate).toBe("2026-12-08");
    expect(resolveDashboardRestingHeartRateForDate(dash, null, true)).toEqual({
      latestBpm: 52,
      timestamp: "2026-12-08T07:00:00.000Z",
    });

    // Specific past date WITH its own reading -> uses that date's sleep and RHR
    const dec07Row = {
      sleep: dec07Sleep,
      restingHeartRate: {
        sampleCount: 1,
        minBpm: 55,
        maxBpm: 55,
        avgBpm: 55,
        latestBpm: 55,
        latestTimestamp: "2026-12-07T07:30:00.000Z",
        samples: [],
      },
      restingHeartRateBpm: 55,
    };
    expect(resolveDashboardSleepForDate(dash, dec07Row, "2026-12-07", false)?.sleepDate).toBe("2026-12-07");
    expect(resolveDashboardRestingHeartRateForDate(dash, dec07Row, false)).toEqual({
      latestBpm: 55,
      timestamp: "2026-12-07T07:30:00.000Z",
    });

    // Specific past date WITHOUT data -> returns null (never leaks Dec 8 latest!)
    const dec06Row = { sleep: null, restingHeartRateBpm: null };
    expect(resolveDashboardSleepForDate(dash, dec06Row, "2026-12-06", false)).toBeNull();
    expect(resolveDashboardRestingHeartRateForDate(dash, dec06Row, false)).toEqual({
      latestBpm: null,
      timestamp: null,
    });
  });

  it("resolves body fat from InBody-calibrated model first and falls back to scale when no InBody exists", () => {
    const calibrated = new Map<string, number>([
      ["2026-12-20", 17.3],
      ["2026-12-21", 17.1],
      ["2026-12-22", 16.9],
    ]);

    // Exact calibrated day
    expect(resolveDashboardBodyFatValue({
      hasInBodyAnchors: true,
      calibratedSeries: calibrated,
      selectedDate: "2026-12-21",
      scaleBodyFatPercent: 21.4,
    })).toEqual({ value: 17.1, source: "inbody-model" });

    // Unmodeled today -> latest calibrated day on or before selectedDate
    expect(resolveDashboardBodyFatValue({
      hasInBodyAnchors: true,
      calibratedSeries: calibrated,
      selectedDate: "2026-12-23",
      scaleBodyFatPercent: 21.0,
    })).toEqual({ value: 16.9, source: "inbody-model" });

    // Date before the earliest calibrated day -> falls back to scale
    expect(resolveDashboardBodyFatValue({
      hasInBodyAnchors: true,
      calibratedSeries: calibrated,
      selectedDate: "2026-11-15",
      scaleBodyFatPercent: 22.8,
    })).toEqual({ value: 22.8, source: "scale" });

    // No InBody measurements at all -> uses scale body fat
    expect(resolveDashboardBodyFatValue({
      hasInBodyAnchors: false,
      calibratedSeries: new Map(),
      selectedDate: "2026-12-23",
      scaleBodyFatPercent: 20.5,
    })).toEqual({ value: 20.5, source: "scale" });

    // Neither InBody nor scale -> null / none
    expect(resolveDashboardBodyFatValue({
      hasInBodyAnchors: false,
      calibratedSeries: new Map(),
      selectedDate: "2026-12-23",
      scaleBodyFatPercent: null,
    })).toEqual({ value: null, source: "none" });
  });

  it("keeps today, which is not over yet, out of the food and step means", () => {
    const days = [
      { date: "2026-12-22", caloriesKcal: 2000, steps: 8000, weightKg: 80 },
      { date: "2026-12-23", caloriesKcal: 2200, steps: 10000, weightKg: 81 },
      { date: "2026-12-24", caloriesKcal: 300, steps: 500, weightKg: 82 },
    ] as DashboardDto["recentDays"];
    const calories = buildDashboardSparkline(days, "caloriesKcal", "2026-12-24", undefined, "2026-12-24");
    expect(calories.average).toBe(2100);
    expect(calories.deltaFromAverage).toBeNull();
    expect(buildDashboardSparkline(days, "weightKg", "2026-12-24", undefined, "2026-12-24").average).toBe(80.5);

    const period = computePeriodAverages(days, "2026-12-24");
    expect(period.caloriesKcal).toBe(2100);
    expect(period.steps).toBe(9000);
    expect(period.weightLatestKg).toBe(82);
    expect(computePeriodAverages(days.slice(2), "2026-12-24").caloriesKcal).toBe(300);
  });
});
