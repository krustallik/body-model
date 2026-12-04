import { describe, expect, it } from "vitest";
import { trainingExerciseMappingSnapshotJsonV1 } from "@/modules/training/exercise-mapping-snapshot";
import {
  buildBodyMapTrainingAnalyticsV1,
  type BodyMapAnalyticsSessionInputV1,
} from "@/modules/training/body-map-training-analytics-v1";
import { assessBodyMapMusclePerformanceV1 } from "@/modules/training/body-map-training-performance-v1";

const completedAt = (date: string, offsetsSeconds: readonly number[] | null): Array<Date | null> =>
  offsetsSeconds?.map((seconds) => new Date(Date.parse(`${date}T17:00:00.000Z`) + seconds * 1_000))
    ?? [null, null, null];

function session(input: {
  id: number;
  date: string;
  weightKg?: number;
  entryMode?: string;
  trainingLocalDate?: string | null;
  restBeforeSecondsBySet?: readonly (number | null)[];
  completionOffsetsSeconds?: readonly number[] | null;
}): BodyMapAnalyticsSessionInputV1 {
  const at = new Date(`${input.date}T17:00:00.000Z`);
  const completions = completedAt(input.date, input.completionOffsetsSeconds ?? null);
  return {
    id: input.id,
    entryMode: input.entryMode ?? "LIVE",
    trainingLocalDate: input.trainingLocalDate ?? null,
    effectiveAccountingAt: input.entryMode === "MANUAL_RETROSPECTIVE" ? null : at,
    matchedWorkout: null,
    webStartedAt: input.entryMode === "MANUAL_RETROSPECTIVE" ? null : at,
    createdAt: at,
    accountingTimeZone: "UTC",
    sessionIntent: "regular",
    sessionLoadAssessment: "NOT_LIGHTER",
    trainingBlockLabel: "Base",
    trainingWeekNumber: input.id,
    exercises: [{
      id: input.id * 10,
      snapshotExerciseName: "Incline dumbbell press",
      sortOrder: 0,
      plannedSets: 3,
      plannedRepsMin: 8,
      plannedRepsMax: 10,
      plannedRir: 2,
      resistanceType: "EXTERNAL_WEIGHT",
      muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1("incline_dumbbell_press_30deg"),
      sourceExerciseCatalog: { stableKey: "incline_dumbbell_press_30deg" },
      sets: Array.from({ length: 3 }, (_, index) => ({
        id: input.id * 100 + index,
        setNumber: index + 1,
        reps: 8,
        weightKg: input.weightKg ?? 20 + input.id,
        bandNominalResistanceKg: null,
        rir: 2,
        restBeforeSeconds: input.restBeforeSecondsBySet?.[index] ?? null,
        completedAt: completions[index]!,
      })),
    }],
  };
}

function build(sessions: BodyMapAnalyticsSessionInputV1[]) {
  return buildBodyMapTrainingAnalyticsV1({
    weeks: 12,
    now: new Date("2026-09-10T00:00:00.000Z"),
    sessions,
  });
}

describe("Body Map completion-interval pace context v1", () => {
  it("keeps missing and changed manual rest out of set-pair eligibility while retaining the context flag", () => {
    const sessions = [
      session({ id: 1, date: "2026-07-01", weightKg: 20, restBeforeSecondsBySet: [null, null, null] }),
      session({ id: 2, date: "2026-07-16", weightKg: 22, restBeforeSecondsBySet: [60, 90, 120] }),
      session({ id: 3, date: "2026-07-31", weightKg: 24, restBeforeSecondsBySet: [null, 180, 240] }),
      session({ id: 4, date: "2026-08-15", weightKg: 26, restBeforeSecondsBySet: [30, null, 300] }),
    ];
    const analytics = build(sessions);
    const group = analytics.groups.find(({ groupId }) => groupId === "chest")!;
    const exercise = group.exercises.find(({ stableKey }) => stableKey === "incline_dumbbell_press_30deg")!;
    const assessment = assessBodyMapMusclePerformanceV1({ groupReport: group, anatomyId: null });
    const assessedExercise = assessment.exercises.find(({ stableKey }) => stableKey === "incline_dumbbell_press_30deg")!;

    expect(exercise.performanceTrend).toMatchObject({ status: "improving", comparableSessionCount: 4, comparedSetPairs: 9 });
    expect(assessedExercise.status).toBe("progress");
    expect(assessedExercise.hasRestMismatch).toBe(true);
  });

  it("compares corresponding halves and retains counts plus within-session pace changes", () => {
    const analytics = build([
      session({ id: 1, date: "2026-07-01", completionOffsetsSeconds: [0, 60, 180] }),
      session({ id: 2, date: "2026-07-16", completionOffsetsSeconds: [0, 120, 300] }),
      session({ id: 3, date: "2026-07-31", completionOffsetsSeconds: [0, 120, 180] }),
    ]);
    const exercise = analytics.groups.find(({ groupId }) => groupId === "chest")!.exercises[0]!;

    expect(exercise.performanceTrend.paceComparisons).toEqual([
      {
        previousSessionId: 1,
        currentSessionId: 2,
        previous: {
          status: "available",
          firstHalf: { meanIntervalSeconds: 60, intervalCount: 1 },
          secondHalf: { meanIntervalSeconds: 120, intervalCount: 1 },
          withinSessionChangeSeconds: 60,
        },
        current: {
          status: "available",
          firstHalf: { meanIntervalSeconds: 120, intervalCount: 1 },
          secondHalf: { meanIntervalSeconds: 180, intervalCount: 1 },
          withinSessionChangeSeconds: 60,
        },
        firstHalfMeanChangeSeconds: 60,
        secondHalfMeanChangeSeconds: 60,
      },
      {
        previousSessionId: 2,
        currentSessionId: 3,
        previous: {
          status: "available",
          firstHalf: { meanIntervalSeconds: 120, intervalCount: 1 },
          secondHalf: { meanIntervalSeconds: 180, intervalCount: 1 },
          withinSessionChangeSeconds: 60,
        },
        current: {
          status: "available",
          firstHalf: { meanIntervalSeconds: 120, intervalCount: 1 },
          secondHalf: { meanIntervalSeconds: 60, intervalCount: 1 },
          withinSessionChangeSeconds: -60,
        },
        firstHalfMeanChangeSeconds: 0,
        secondHalfMeanChangeSeconds: -120,
      },
    ]);
  });

  it("keeps retrospective or timestamp-free sessions unavailable instead of inventing zero pace", () => {
    // Supplied timestamps are intentionally ignored when the entry mode is retrospective.
    const analytics = build([
      session({ id: 1, date: "2026-07-01", entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: "2026-07-01", completionOffsetsSeconds: [0, 60, 120] }),
      session({ id: 2, date: "2026-07-16", completionOffsetsSeconds: null }),
      session({ id: 3, date: "2026-07-31", completionOffsetsSeconds: [0, 60, 120] }),
    ]);
    const comparisons = analytics.groups.find(({ groupId }) => groupId === "chest")!.exercises[0]!.performanceTrend.paceComparisons!;

    expect(comparisons).toEqual([
      {
        previousSessionId: 1,
        currentSessionId: 2,
        previous: { status: "unavailable", reason: "not-live-session" },
        current: { status: "unavailable", reason: "insufficient-completion-intervals" },
        firstHalfMeanChangeSeconds: null,
        secondHalfMeanChangeSeconds: null,
      },
      {
        previousSessionId: 2,
        currentSessionId: 3,
        previous: { status: "unavailable", reason: "insufficient-completion-intervals" },
        current: {
          status: "available",
          firstHalf: { meanIntervalSeconds: 60, intervalCount: 1 },
          secondHalf: { meanIntervalSeconds: 60, intervalCount: 1 },
          withinSessionChangeSeconds: 0,
        },
        firstHalfMeanChangeSeconds: null,
        secondHalfMeanChangeSeconds: null,
      },
    ]);
  });
});
