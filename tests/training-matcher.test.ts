import { describe, expect, it } from "vitest";
import {
  autoMatchExclusionReason,
  isMatchableStrengthWorkoutType,
  matchDiaryToWorkouts,
} from "@/modules/training/training.matcher";

const session = {
  startAt: new Date("2026-09-17T16:02:00Z"),
  endAt: new Date("2026-09-17T17:18:00Z"),
};

function strength(id: number, startAt: string, endAt: string, alreadyMatched = false) {
  return {
    id,
    type: "Traditional Strength Training",
    startAt: new Date(startAt),
    endAt: new Date(endAt),
    alreadyMatched,
  };
}

describe("matchDiaryToWorkouts", () => {
  it("case 1: unique strongly overlapping strength workout → MATCH", () => {
    const result = matchDiaryToWorkouts(session, [
      strength(1, "2026-09-17T16:04:00Z", "2026-09-17T17:17:00Z"),
    ]);
    expect(result.kind).toBe("MATCH");
    expect(result.workoutId).toBe(1);
  });

  it("case 4: two plausible strength workouts → AMBIGUOUS", () => {
    const result = matchDiaryToWorkouts(session, [
      strength(1, "2026-09-17T16:03:00Z", "2026-09-17T17:16:00Z"),
      strength(2, "2026-09-17T16:05:00Z", "2026-09-17T17:15:00Z"),
    ]);
    expect(result.kind).toBe("AMBIGUOUS");
    expect(result.workoutId).toBeNull();
    expect(result.plausible).toHaveLength(2);
  });

  it("case 5: stair/stepper overlapping diary is never a candidate", () => {
    const result = matchDiaryToWorkouts(session, [
      {
        id: 9,
        type: "Stair Climbing",
        startAt: new Date("2026-09-17T16:02:00Z"),
        endAt: new Date("2026-09-17T17:18:00Z"),
      },
    ]);
    expect(result.kind).toBe("NO_MATCH");
    expect(result.plausible).toHaveLength(0);
  });

  it("case 7 conceptually: already-matched workout is skipped", () => {
    const result = matchDiaryToWorkouts(session, [
      strength(1, "2026-09-17T16:04:00Z", "2026-09-17T17:17:00Z", true),
    ]);
    expect(result.kind).toBe("NO_MATCH");
  });

  it("case 9: no candidate → NO_MATCH (service keeps PENDING)", () => {
    const result = matchDiaryToWorkouts(session, []);
    expect(result.kind).toBe("NO_MATCH");
  });

  it("ignores non-strength types and does not use kcal", () => {
    const result = matchDiaryToWorkouts(session, [
      {
        id: 3,
        type: "Walking",
        startAt: new Date("2026-09-17T16:02:00Z"),
        endAt: new Date("2026-09-17T17:18:00Z"),
      },
      strength(4, "2026-09-17T12:00:00Z", "2026-09-17T12:40:00Z"),
    ]);
    expect(result.kind).toBe("NO_MATCH");
  });

  it("auto-matches a unique strength workout with a 14-minute start skew and identical end", () => {
    const result = matchDiaryToWorkouts(
      {
        startAt: new Date("2026-09-19T15:38:00Z"),
        endAt: new Date("2026-09-19T16:46:00Z"),
      },
      [strength(19, "2026-09-19T15:24:00Z", "2026-09-19T16:46:00Z")],
    );
    expect(result.kind).toBe("MATCH");
    expect(result.workoutId).toBe(19);
  });

  it("auto-matches a unique candidate at the ±1 hour start bound", () => {
    const result = matchDiaryToWorkouts(session, [
      strength(6, "2026-09-17T15:02:00Z", "2026-09-17T16:57:00Z"),
    ]);
    expect(result.kind).toBe("MATCH");
    expect(result.workoutId).toBe(6);
  });

  it("does not treat a workout more than an hour off as a candidate", () => {
    const result = matchDiaryToWorkouts(session, [
      strength(7, "2026-09-17T15:01:00Z", "2026-09-17T16:17:00Z"),
    ]);
    expect(result.kind).toBe("NO_MATCH");
    expect(result.plausible).toHaveLength(0);
  });

  it("tells a workout of the same time from one that only touches the session", () => {
    // Half the session's length: too different to link, yet clearly the same time.
    expect(matchDiaryToWorkouts(session, [strength(8, "2026-09-17T16:20:00Z", "2026-09-17T16:45:00Z")]))
      .toMatchObject({ kind: "NO_MATCH", sharesTime: true });
    expect(matchDiaryToWorkouts(session, [strength(9, "2026-09-17T20:00:00Z", "2026-09-17T21:00:00Z")]))
      .toMatchObject({ kind: "NO_MATCH", sharesTime: false });
    expect(matchDiaryToWorkouts(session, [{ ...strength(8, "2026-09-17T16:20:00Z", "2026-09-17T16:45:00Z"), alreadyMatched: true }]))
      .toMatchObject({ kind: "NO_MATCH", sharesTime: false });
  });

  it("rejects unique but weak duration compatibility as NO_MATCH", () => {
    const result = matchDiaryToWorkouts(session, [
      // Overlaps but duration relative delta exceeds maxDurationRelativeDelta.
      strength(5, "2026-09-17T16:18:00Z", "2026-09-17T17:05:00Z"),
    ]);
    expect(result.kind).toBe("NO_MATCH");
  });
});

describe("strength matching eligibility", () => {
  it("accepts only canonical traditional strength training", () => {
    expect(isMatchableStrengthWorkoutType("Traditional Strength Training")).toBe(true);
    expect(isMatchableStrengthWorkoutType("Stair Climbing")).toBe(false);
    expect(isMatchableStrengthWorkoutType("Running")).toBe(false);
  });

  const eligible = {
    status: "COMPLETED",
    entryMode: "LIVE",
    matchStatus: "PENDING",
    matchMethod: null,
    matchedWorkoutId: null,
    webStartedAt: "2026-09-17T16:02:00.000Z",
  } as const;

  it("lets a completed live pending session be auto-matched", () => {
    expect(autoMatchExclusionReason({ ...eligible })).toBeNull();
  });

  it("keeps manual, backfill, retrospective and unfinished sessions out of auto-matching", () => {
    expect(autoMatchExclusionReason({ ...eligible, matchMethod: "MANUAL" })).toBe("manual_sticky");
    expect(autoMatchExclusionReason({ ...eligible, matchMethod: "DIRECT_BACKFILL" })).toBe("direct_backfill_sticky");
    expect(autoMatchExclusionReason({ ...eligible, entryMode: "RETROSPECTIVE" })).toBe("retrospective");
    expect(autoMatchExclusionReason({ ...eligible, status: "ACTIVE" })).toBe("not_completed");
    expect(autoMatchExclusionReason({ ...eligible, webStartedAt: null })).toBe("no_live_start");
  });

  it("keeps a settled automatic match out of re-matching, but lets a timed-out session meet a late workout", () => {
    expect(autoMatchExclusionReason({
      ...eligible, matchStatus: "MATCHED", matchMethod: "AUTO", matchedWorkoutId: 7,
    })).toBe("already_matched");
    expect(autoMatchExclusionReason({
      ...eligible, matchStatus: "UNMATCHED", matchMethod: "AUTO",
    })).toBeNull();
  });
});
