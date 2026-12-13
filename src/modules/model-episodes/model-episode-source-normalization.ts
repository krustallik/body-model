import { normalizeDailyMeasurements } from "@/modules/days/measurement-policy";
import { resolveWorkoutFeedObserved } from "@/modules/health/workout-feed-coverage";

type DecimalLike = { toNumber(): number; isZero?: () => boolean } | null;

export function normalizeModelEpisodeSourceMeasurementsV1<
  TDay extends {
    date: string;
    weightKg: number | null;
    bodyFatPercent: DecimalLike;
    caloriesKcal: number | null;
    proteinG: number | null;
    fatG: number | null;
    carbsG: number | null;
    averageWalkingSpeedKmh: DecimalLike;
    walkingDistanceKm: DecimalLike;
    strengthTrainingMinutes: DecimalLike;
    workoutFeedObserved: boolean | null;
    rawPayload: unknown;
  },
  TSnapshot extends {
    walkingDistanceKm: DecimalLike;
  },
  TActivityInterval extends {
    metric: string;
    value: { toNumber(): number };
  },
>(input: {
  days: readonly TDay[];
  snapshots: readonly TSnapshot[];
  activityIntervals: readonly TActivityInterval[];
}) {
  return {
    days: input.days.map(normalizeDailyMeasurements).map((day) => ({
      ...day,
      bodyFatPercent: day.bodyFatPercent?.toNumber() ?? null,
      averageWalkingSpeedKmh: day.averageWalkingSpeedKmh?.toNumber() ?? null,
      walkingDistanceKm: day.walkingDistanceKm?.toNumber() ?? null,
      strengthTrainingMinutes: day.strengthTrainingMinutes?.toNumber() ?? null,
      workoutFeedObserved: day.workoutFeedObserved
        ?? (resolveWorkoutFeedObserved(day.rawPayload) ? true : null),
    })),
    snapshots: input.snapshots.map(normalizeDailyMeasurements).map((snapshot) => ({
      ...snapshot,
      walkingDistanceKm: snapshot.walkingDistanceKm?.toNumber() ?? null,
    })),
    activityIntervals: input.activityIntervals.map((interval) => ({
      ...interval,
      metric: interval.metric as "steps" | "walking-distance-km",
      value: interval.value.toNumber(),
    })),
  };
}

/** An empty health day for a date that only has diary entries (no phone row): every phone field unknown. */
export function blankModelDaySource<T>(date: string): T {
  return {
    date,
    weightKg: null,
    bodyFatPercent: null,
    caloriesKcal: null,
    proteinG: null,
    fatG: null,
    carbsG: null,
    averageWalkingSpeedKmh: null,
    walkingDistanceKm: null,
    strengthTrainingMinutes: null,
    workoutFeedObserved: null,
    rawPayload: null,
  } as unknown as T;
}
