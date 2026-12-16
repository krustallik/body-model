import { emptyHeartRateDay } from "./health-preferences-mask";
import { DAILY_METRIC_FIELDS, type DailyMetricDto } from "./day.types";

/**
 * A calendar day that has no Health row. It carries no measurements, so the
 * nutrition step can add the calorie-diary totals for that date and the
 * dashboard can show them.
 */
export function diaryOnlyDailyMetric(date: string): DailyMetricDto {
  const emptyMetrics = Object.fromEntries(DAILY_METRIC_FIELDS.map((field) => [field, null])) as Record<(typeof DAILY_METRIC_FIELDS)[number], number | null>;
  return {
    ...emptyMetrics,
    date,
    updatedAt: null,
    hasHealthRecord: false,
    workouts: [],
    totalWorkoutMinutes: null,
    workoutSource: "none",
    workoutFeedObserved: null,
    heartRate: emptyHeartRateDay(),
    restingHeartRate: emptyHeartRateDay(),
    restingHeartRateBpm: null,
    sleepMinutes: null,
    sleep: null,
  };
}
