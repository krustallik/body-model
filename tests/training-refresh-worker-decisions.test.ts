import { describe, expect, it } from "vitest";
import {
  dateList,
  deriveTrainingRefreshInputs,
  enumerateDates,
  hasCompleteSupportedTrainingRefreshEvidence,
  instantsFromJson,
  retryDelaySeconds,
  TRAINING_REFRESH_ATTEMPTS_PER_SLOT,
  TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS,
  TRAINING_REFRESH_MAX_FALLBACK_DAYS,
  trainingRefreshFallbackDays,
  trainingRefreshFallbackNow,
  uniqueIntegers,
  type TrainingRefreshDecisionSourceChange,
} from "@/modules/training/training-refresh-worker-decisions";

function change(overrides: Partial<TrainingRefreshDecisionSourceChange> = {}): TrainingRefreshDecisionSourceChange {
  return {
    operationKind: "stepper_workout_update",
    affectedSessionIds: [9, 9],
    affectedWorkoutIds: [31],
    publicationBlockSourceKeys: ["44", "31"],
    oldModelDates: ["2026-10-04", "invalid"],
    newModelDates: ["2026-10-05"],
    oldEventInstants: null,
    newEventInstants: null,
    schemaVersion: 1,
    evidenceComplete: true,
    ...overrides,
  };
}

describe("pure Training refresh worker decisions", () => {
  it("keeps valid model dates unique and sorted", () => {
    expect(dateList([
      change(),
      change({ oldModelDates: ["2026-10-04"], newModelDates: ["2026-10-03"] }),
    ])).toEqual(["2026-10-03", "2026-10-04", "2026-10-05"]);
  });

  it("accepts only parseable string instants from JSON-shaped values", () => {
    expect(instantsFromJson(["2026-10-04T10:00:00Z", 3, "not-a-date", null]))
      .toEqual([new Date("2026-10-04T10:00:00Z")]);
    expect(instantsFromJson(null)).toEqual([]);
  });

  it("normalizes positive safe IDs and enumerates both date endpoints", () => {
    expect(uniqueIntegers([4, -1, 4, 2, 1.5, Number.MAX_SAFE_INTEGER + 1])).toEqual([2, 4]);
    expect(enumerateDates("2026-10-04", "2026-10-06")).toEqual([
      "2026-10-04", "2026-10-05", "2026-10-06",
    ]);
  });

  it("builds sorted affected IDs, exact block keys, dates and scoped candidates", () => {
    const derived = deriveTrainingRefreshInputs({
      sourceChanges: [change()],
      affectedSessionIds: [12],
      manualRecalculation: false,
    });

    expect(derived).toEqual({
      affectedSessionIds: [9, 12],
      affectedWorkoutIds: [31],
      candidateScope: { strengthSessionIds: [9, 12], workoutIds: [31] },
      publicationBlockSourceKeys: ["31", "44"],
      stepperPublicationBlockSourceKeys: ["31", "44"],
      stepperSourceDates: ["2026-10-04", "2026-10-05"],
      healthWeightSourceDates: [],
    });
  });

  it("uses full scope for manual work or unscoped source evidence", () => {
    expect(deriveTrainingRefreshInputs({
      sourceChanges: [change()], affectedSessionIds: [], manualRecalculation: true,
    }).candidateScope).toBeUndefined();
    expect(deriveTrainingRefreshInputs({
      sourceChanges: [change({ affectedSessionIds: [], affectedWorkoutIds: [] })],
      affectedSessionIds: [],
      manualRecalculation: false,
    }).candidateScope).toBeUndefined();
  });

  it("requires complete v1 evidence and preserves capped exponential retry timing", () => {
    expect(hasCompleteSupportedTrainingRefreshEvidence([change()])).toBe(true);
    expect(hasCompleteSupportedTrainingRefreshEvidence([change({ evidenceComplete: false })])).toBe(false);
    expect(hasCompleteSupportedTrainingRefreshEvidence([change({ schemaVersion: 2 })])).toBe(false);
    expect([1, 2, 7, 8, 10].map(retryDelaySeconds)).toEqual([30, 60, 1_920, 3_600, 3_600]);
  });
});

describe("fallback window for repeated Training refresh failures", () => {
  it("uses the full period for the first attempts", () => {
    expect([0, 1, TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS].map(trainingRefreshFallbackDays)).toEqual([0, 0, 0]);
  });

  it("leaves out more of the newest days on each later attempt of a slot", () => {
    expect(TRAINING_REFRESH_ATTEMPTS_PER_SLOT).toBe(5);
    expect([3, 4, 5].map(trainingRefreshFallbackDays)).toEqual([1, 3, TRAINING_REFRESH_MAX_FALLBACK_DAYS]);
  });

  it("stops at the soft-stale cap however many attempts have failed", () => {
    expect(trainingRefreshFallbackDays(2 + TRAINING_REFRESH_MAX_FALLBACK_DAYS)).toBe(TRAINING_REFRESH_MAX_FALLBACK_DAYS);
    expect(trainingRefreshFallbackDays(500)).toBe(TRAINING_REFRESH_MAX_FALLBACK_DAYS);
  });

  it("treats a malformed attempt count as the full period", () => {
    expect([Number.NaN, Number.POSITIVE_INFINITY, -3, 2.5].map(trainingRefreshFallbackDays)).toEqual([0, 0, 0, 0]);
  });

  it("keeps the clock unchanged for the full period and moves it back by whole days otherwise", () => {
    const now = new Date("2026-12-10T22:05:00.000Z");
    expect(trainingRefreshFallbackNow(now, 0)).toBeUndefined();
    expect(trainingRefreshFallbackNow(now, 1)?.toISOString()).toBe("2026-12-09T22:05:00.000Z");
    expect(trainingRefreshFallbackNow(now, 3)?.toISOString()).toBe("2026-12-07T22:05:00.000Z");
  });
});

