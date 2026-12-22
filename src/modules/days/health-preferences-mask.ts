import type { HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import type { DashboardDto } from "./dashboard.types";
import type { DailyMetricDto, HeartRateDayDto, NightlySleepSummaryDto } from "./day.types";
import type { HistoryChartDay } from "./history-chart-data";

/**
 * Presentation-time masking for the HealthSync switches. Stored data is never
 * deleted: switching a field back on brings the history back. The same
 * preferences also travel in the response so the pages can hide the headings,
 * columns and charts of a switched-off field instead of showing empty cells.
 */
type MaskPreferences = Pick<HealthSyncPreferences, "heartRate" | "restingHeartRate" | "sleepDuration" | "sleepPhases" | "walkingDistance"> & Partial<Pick<HealthSyncPreferences, "stepsTracking" | "walkingSpeedSync" | "workTracking">>;

const EMPTY_HEART_RATE = {
  sampleCount: 0, minBpm: null, maxBpm: null, avgBpm: null, latestBpm: null, latestTimestamp: null, samples: [],
} as const;

/** A day with no heart rate samples: what a switched-off heart rate looks like to the pages. */
export function emptyHeartRateDay(): HeartRateDayDto {
  return { ...EMPTY_HEART_RATE, samples: [] };
}

export function maskSleepSummary(
  sleep: NightlySleepSummaryDto | null | undefined,
  preferences: MaskPreferences,
): NightlySleepSummaryDto | null {
  if (!sleep || !preferences.sleepDuration) return null;
  if (preferences.sleepPhases) return sleep;
  return { ...sleep, segments: [], coreMinutes: 0, deepMinutes: 0, remMinutes: 0, awakeMinutes: 0, unspecifiedSleepMinutes: 0 };
}

export function maskDayForPreferences<T extends DailyMetricDto>(day: T, preferences: MaskPreferences): T {
  const masked: T = { ...day };
  if (!preferences.walkingDistance) masked.walkingDistanceKm = null;
  // Callers that pass a subset of the switches keep steps unless the switch is explicitly off.
  if (preferences.stepsTracking === false) {
    masked.steps = null;
    masked.averageWalkingSpeedKmh = null;
  }
  // Callers that pass a subset of the switches keep the speed unless its switch is explicitly off.
  if (preferences.walkingSpeedSync === false) masked.averageWalkingSpeedKmh = null;
  if (!preferences.heartRate && masked.heartRate) masked.heartRate = { ...EMPTY_HEART_RATE, samples: [] };
  if (!preferences.restingHeartRate) {
    masked.restingHeartRateBpm = null;
    if (masked.restingHeartRate) masked.restingHeartRate = { ...EMPTY_HEART_RATE, samples: [] };
  }
  if (!preferences.sleepDuration) masked.sleepMinutes = null;
  if ("sleep" in masked) masked.sleep = maskSleepSummary(masked.sleep, preferences);
  return masked;
}

export function maskChartDayForPreferences(day: HistoryChartDay, preferences: MaskPreferences): HistoryChartDay {
  const walkingSpeedAllowed = preferences.stepsTracking !== false && preferences.walkingSpeedSync !== false;
  return {
    ...day,
    steps: preferences.stepsTracking === false ? null : day.steps,
    averageWalkingSpeedKmh: walkingSpeedAllowed ? (day.averageWalkingSpeedKmh ?? null) : null,
    walkingDistanceKm: preferences.walkingDistance ? day.walkingDistanceKm : null,
    workMinutes: preferences.workTracking === false ? null : (day.workMinutes ?? null),
    sleepMinutes: preferences.sleepDuration ? day.sleepMinutes : null,
    restingHeartRateLatest: preferences.restingHeartRate ? day.restingHeartRateLatest : null,
  };
}

export function maskDashboardForPreferences(dashboard: DashboardDto, preferences: MaskPreferences): DashboardDto {
  const walkingSpeedAllowed = preferences.stepsTracking !== false && preferences.walkingSpeedSync !== false;
  return {
    ...dashboard,
    today: dashboard.today ? maskDayForPreferences(dashboard.today, preferences) : null,
    recentDays: dashboard.recentDays.map((day) => maskDayForPreferences(day, preferences)),
    restingHeartRate: preferences.restingHeartRate ? dashboard.restingHeartRate : { latestBpm: null, timestamp: null },
    sleep: maskSleepSummary(dashboard.sleep, preferences),
    ...(dashboard.walkingSpeedFallbackKmh !== undefined
      ? { walkingSpeedFallbackKmh: walkingSpeedAllowed ? dashboard.walkingSpeedFallbackKmh : null }
      : {}),
  };
}
