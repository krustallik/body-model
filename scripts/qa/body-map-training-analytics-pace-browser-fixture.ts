import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import {
  buildBodyMapTrainingAnalyticsV1,
  type BodyMapAnalyticsSessionInputV1,
} from "@/modules/training/body-map-training-analytics-v1";

function session(id: number, date: string, offsetsSeconds: readonly number[] | null): BodyMapAnalyticsSessionInputV1 {
  const start = Date.parse(`${date}T17:00:00.000Z`);
  const at = new Date(start);
  return {
    id,
    entryMode: "LIVE",
    trainingLocalDate: null,
    effectiveAccountingAt: at,
    matchedWorkout: null,
    webStartedAt: at,
    createdAt: at,
    accountingTimeZone: "UTC",
    sessionIntent: "regular",
    sessionLoadAssessment: "NOT_LIGHTER",
    trainingBlockLabel: "Synthetic QA base block",
    trainingWeekNumber: id,
    exercises: [{
      id: id * 10,
      snapshotExerciseName: "Synthetic incline dumbbell press",
      sortOrder: 0,
      plannedSets: 3,
      plannedRepsMin: 8,
      plannedRepsMax: 10,
      plannedRir: 2,
      resistanceType: "EXTERNAL_WEIGHT",
      muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("incline_dumbbell_press_30deg"),
      sourceExerciseCatalog: { stableKey: "incline_dumbbell_press_30deg" },
      sets: Array.from({ length: 3 }, (_, index) => ({
        id: id * 100 + index,
        setNumber: index + 1,
        reps: 8,
        weightKg: 20 + id,
        bandNominalResistanceKg: null,
        rir: 2,
        restBeforeSeconds: null,
        completedAt: offsetsSeconds === null ? null : new Date(start + offsetsSeconds[index]! * 1_000),
      })),
    }],
  };
}

export function makeBodyMapPaceBrowserFixture() {
  const analytics = buildBodyMapTrainingAnalyticsV1({
    weeks: 12,
    now: new Date("2026-09-10T00:00:00.000Z"),
    sessions: [
      session(1, "2026-07-01", [0, 60, 180]),
      session(2, "2026-07-16", [0, 120, 300]),
      session(3, "2026-07-31", [0, 120, 180]),
      session(4, "2026-08-15", null),
    ],
  });
  return {
    ...analytics,
    coverage: {
      ...analytics.coverage,
      note: "Synthetic QA fixture; not user data.",
    },
    sessionContexts: [],
  };
}
