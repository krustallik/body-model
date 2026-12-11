import type { HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import type { DailyMetricDto, NightlySleepSummaryDto } from "./day.types";
import type { TrainingDayFact } from "./training-day-fact";

export interface DashboardDto {
  today: DailyMetricDto | null;
  todayTrainingDay: TrainingDayFact;
  recentDays: DailyMetricDto[];
  recentTrainingDays: TrainingDayFact[];
  hasToday: boolean;
  lastSync: {
    at: string | null;
    status: null;
  };
  restingHeartRate: { latestBpm: number | null; timestamp: string | null };
  sleep: NightlySleepSummaryDto | null;
  /** Which optional HealthSync fields are on; absent means all of them. */
  healthSyncPreferences?: HealthSyncPreferences;
}
