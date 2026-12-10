import { describe, expect, it } from "vitest";
import { normalizeModelEpisodeSourceMeasurementsV1 } from "@/modules/model-episodes/model-episode-source-normalization";

const decimal = (value: number) => ({ toNumber: () => value, isZero: () => value === 0 });

describe("model episode source normalization", () => {
  it("preserves observed activity zeros while normalizing absent measurements and feed coverage", () => {
    const result = normalizeModelEpisodeSourceMeasurementsV1({
      days: [{
        date: "2065-01-01",
        weightKg: 0,
        bodyFatPercent: decimal(0),
        caloriesKcal: 0,
        proteinG: 0,
        fatG: 0,
        carbsG: 0,
        averageWalkingSpeedKmh: decimal(0),
        walkingDistanceKm: decimal(0),
        strengthTrainingMinutes: decimal(0),
        workoutFeedObserved: null,
        rawPayload: { Date: "2065-01-01", Workouts: [] },
      }],
      snapshots: [{ id: 2, walkingDistanceKm: decimal(0), steps: 0 }],
      activityIntervals: [{ id: 3, metric: "steps", value: decimal(0) }],
    });

    expect(result.days[0]).toMatchObject({
      weightKg: null,
      bodyFatPercent: null,
      caloriesKcal: null,
      averageWalkingSpeedKmh: 0,
      walkingDistanceKm: 0,
      strengthTrainingMinutes: 0,
      workoutFeedObserved: true,
    });
    expect(result.snapshots[0]?.walkingDistanceKm).toBe(0);
    expect(result.activityIntervals[0]).toMatchObject({ metric: "steps", value: 0 });
  });

  it("keeps explicit false workout-feed evidence authoritative", () => {
    const result = normalizeModelEpisodeSourceMeasurementsV1({
      days: [{
        date: "2065-01-02", weightKg: null, bodyFatPercent: null,
        caloriesKcal: null, proteinG: null, fatG: null, carbsG: null,
        averageWalkingSpeedKmh: null,
        walkingDistanceKm: null, strengthTrainingMinutes: null,
        workoutFeedObserved: false, rawPayload: { Workouts: [] },
      }],
      snapshots: [],
      activityIntervals: [],
    });
    expect(result.days[0]?.workoutFeedObserved).toBe(false);
  });
});
