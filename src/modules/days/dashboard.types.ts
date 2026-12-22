import type { HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import type { DailyMetricDto, NightlySleepSummaryDto } from "./day.types";
import type { TrainingDayFact } from "./training-day-fact";

export interface DashboardDto {
  today: DailyMetricDto | null;
  todayTrainingDay: TrainingDayFact;
  recentDays: DailyMetricDto[];
  recentTrainingDays: TrainingDayFact[];
  /** Optional extra days loaded before/after the 7-day window when `buffer` is requested for smooth sparkline sliding. */
  bufferDays?: DailyMetricDto[];
  bufferTrainingDays?: TrainingDayFact[];
  hasToday: boolean;
  lastSync: {
    at: string | null;
    status: null;
  };
  restingHeartRate: { latestBpm: number | null; timestamp: string | null };
  sleep: NightlySleepSummaryDto | null;
  /** Fallback average walking speed (km/h) over the recent 7/14/30-day window when today has no speed record. */
  walkingSpeedFallbackKmh?: number | null;
  /** Which optional HealthSync fields are on; absent means all of them. */
  healthSyncPreferences?: HealthSyncPreferences;
}
