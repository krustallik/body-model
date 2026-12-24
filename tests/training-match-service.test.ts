import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { at, fakeDatabase } from "./helpers/training-records";

const { settledWithoutWatch } = vi.hoisted(() => ({ settledWithoutWatch: vi.fn() }));
vi.mock("@/modules/training/watch-match-wait", () => ({ settledWithoutWatch }));

import { SessionNotEditableError, SessionNotFoundError, TrainingConcurrentMutationError, WorkoutAlreadyMatchedError, WorkoutNotEligibleError } from "@/modules/training/training.errors";
import { TrainingMatchService } from "@/modules/training/training-match.service";

const strength = "Traditional Strength Training";
const session = (overrides: Record<string, unknown> = {}) => ({ id: 12, status: "COMPLETED", entryMode: "LIVE", matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null, webStartedAt: at("08:00").toISOString(), webEndedAt: at("09:00").toISOString(), ...overrides });
const watch = (overrides: Record<string, unknown> = {}) => ({ id: 45, type: strength, startAt: at("08:05"), endAt: at("09:05"), matchedDiarySession: null, ...overrides });
const taken = () => new Prisma.PrismaClientKnownRequestError("taken", { code: "P2002", clientVersion: "test" });
const over = (row: unknown, workouts: unknown[] = []) => {
  const repo = {
    getSession: vi.fn().mockResolvedValue(row), findWorkoutsNearInterval: vi.fn().mockResolvedValue(workouts), applyMatchResult: vi.fn(), materializeAccounting: vi.fn(),
    findWorkoutById: vi.fn().mockResolvedValue(workouts[0] ?? null), findPendingCompletedSessionsOverlapping: vi.fn().mockResolvedValue([]), listExpiredPendingMatchSessionIds: vi.fn(),
    listMatchAttention: vi.fn(), countMatchAttention: vi.fn(), toMatchCandidateDtos: (rows: Array<Record<string, unknown>>) => rows.map((item) => ({ ...item, alreadyMatched: item.matchedDiarySession !== null })),
  };
  return { repo, matching: new TrainingMatchService(fakeDatabase() as never, repo as never), results: () => repo.applyMatchResult.mock.calls.map(([input]) => [input.matchStatus, input.matchMethod, input.matchedWorkoutId]) };
};
beforeEach(() => { vi.clearAllMocks(); settledWithoutWatch.mockResolvedValue(false); });

describe("matching a finished session by itself", () => {
  it("links the only workout of that time, as long as the session is still as it was read", async () => {
    const { repo, matching, results } = over(session(), [watch(), watch({ id: 46, type: "Stair Climbing" }), watch({ id: 47, matchedDiarySession: { id: 99 } })]);
    await matching.matchLateWatchWorkout(12, 7);
    expect(results()).toEqual([["MATCHED", "AUTO", 45]]);
    expect(repo.applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({ deadlineMode: "training-debounce", expectedCurrentMatch: { matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null } }));
  });

  it("asks the person when two workouts fit, or when another session took the only one", async () => {
    const two = over(session(), [watch(), watch({ id: 46 })]);
    await two.matching.tryAutoMatchSession(12, 7);
    expect(two.results()).toEqual([["AMBIGUOUS", null, null]]);
    const race = over(session(), [watch()]);
    race.repo.applyMatchResult.mockRejectedValueOnce(taken());
    await race.matching.tryAutoMatchSession(12, 7);
    expect(race.results()).toEqual([["MATCHED", "AUTO", 45], ["AMBIGUOUS", null, null]]);
  });

  it("keeps waiting while nothing fits, and a session that stopped waiting never waits again", async () => {
    const waiting = over(session());
    await waiting.matching.tryAutoMatchSession(12, 7);
    expect(waiting.results()).toEqual([]);
    const reopened = over(session({ matchStatus: "AMBIGUOUS" }));
    await reopened.matching.tryAutoMatchSession(12, 7);
    expect(reopened.results()).toEqual([["PENDING", null, null]]);
    const stopped = over(session({ matchStatus: "UNMATCHED", matchMethod: "AUTO" }));
    await stopped.matching.tryAutoMatchSession(12, 7);
    expect(stopped.results()).toEqual([]);
    const shared = over(session({ matchStatus: "UNMATCHED", matchMethod: "AUTO" }), [watch({ endAt: at("08:20") })]);
    await shared.matching.tryAutoMatchSession(12, 7);
    expect(shared.results()).toEqual([["AMBIGUOUS", null, null]]);
  });

  it("gives way to a person who answered first, and passes on a real failure", async () => {
    for (const workouts of [[watch()], [watch(), watch({ id: 46 })]]) {
      const { repo, matching } = over(session(), workouts);
      repo.applyMatchResult.mockRejectedValueOnce(new TrainingConcurrentMutationError());
      await expect(matching.tryAutoMatchSession(12, 7)).resolves.toBeUndefined();
      repo.applyMatchResult.mockRejectedValueOnce(new Error("database is down"));
      await expect(matching.tryAutoMatchSession(12, 7)).rejects.toThrow("database is down");
    }
  });

  it.each([["missing", null], ["running", session({ status: "ACTIVE" })], ["linked by hand", session({ matchMethod: "MANUAL" })], ["without a length", session({ webEndedAt: null })], ["ending before it starts", session({ webEndedAt: at("07:00").toISOString() })]])("does not look for a workout of a session that is %s", async (_, row) => {
    const { repo, matching } = over(row, [watch()]);
    await matching.tryAutoMatchSession(12, 7);
    expect(repo.applyMatchResult).not.toHaveBeenCalled();
  });

  it("does not look at all when the watch is switched off", async () => {
    settledWithoutWatch.mockResolvedValue(true);
    const { repo, matching } = over(session(), [watch()]);
    await matching.tryAutoMatchSession(12, 7);
    expect(repo.findWorkoutsNearInterval).not.toHaveBeenCalled();
  });

  it("goes over the sessions of a synced day, except those a person linked or that have no hour", async () => {
    const { repo, matching, results } = over(session(), [watch()]);
    repo.findPendingCompletedSessionsOverlapping.mockResolvedValue([session(), session({ id: 13, matchMethod: "MANUAL" }), session({ id: 14, matchMethod: "DIRECT_BACKFILL" }), session({ id: 15, entryMode: "RETROSPECTIVE" }), session({ id: 16, webStartedAt: null })]);
    expect(await matching.afterHealthSyncMatch("2026-10-12", { profileId: 7, timezone: "UTC" })).toBe(true);
    expect(repo.findPendingCompletedSessionsOverlapping).toHaveBeenCalledWith({ profileId: 7, windowStart: at("00:00"), windowEnd: new Date("2026-10-13T00:00:00.000Z") });
    expect(results()).toEqual([["MATCHED", "AUTO", 45]]);
    expect(repo.applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({ deadlineMode: "health-fast" }));
  });
});

describe("the person's own answer", () => {
  it("links a workout, says there is none, or waits for the watch again", async () => {
    const link = over(session(), [watch()]);
    await link.matching.manualMatch(12, { workoutId: 45 }, 7);
    expect(link.results()).toEqual([["MATCHED", "MANUAL", 45]]);
    expect(link.repo.materializeAccounting).toHaveBeenCalledWith({ sessionId: 12, profileId: 7, mode: "ordinary" });
    const none = over(session());
    await none.matching.manualMatch(12, { workoutId: null }, 7);
    expect(none.results()).toEqual([["UNMATCHED", "MANUAL", null]]);
    const again = over(session({ matchStatus: "UNMATCHED", matchMethod: "MANUAL" }));
    await again.matching.manualMatch(12, { action: "resume-pending" }, 7);
    expect(again.results()).toEqual([["PENDING", null, null]]);
    await expect(over(session()).matching.manualMatch(12, { action: "resume-pending" }, 7)).rejects.toBeInstanceOf(SessionNotEditableError);
  });

  it("refuses a workout that is missing, of another kind or already taken", async () => {
    await expect(over(session()).matching.manualMatch(12, { workoutId: 45 }, 7)).rejects.toBeInstanceOf(WorkoutNotEligibleError);
    await expect(over(session(), [watch({ type: "Stair Climbing" })]).matching.manualMatch(12, { workoutId: 45 }, 7)).rejects.toBeInstanceOf(WorkoutNotEligibleError);
    await expect(over(session(), [watch({ matchedDiarySession: { id: 99 } })]).matching.manualMatch(12, { workoutId: 45 }, 7)).rejects.toBeInstanceOf(WorkoutAlreadyMatchedError);
    const race = over(session(), [watch()]);
    race.repo.applyMatchResult.mockRejectedValueOnce(taken());
    await expect(race.matching.manualMatch(12, { workoutId: 45 }, 7)).rejects.toBeInstanceOf(WorkoutAlreadyMatchedError);
    race.repo.applyMatchResult.mockRejectedValueOnce(new Error("database is down"));
    await expect(race.matching.manualMatch(12, { workoutId: 45 }, 7)).rejects.toThrow("database is down");
  });

  it("needs a finished session", async () => {
    for (const row of [null, session({ status: "ACTIVE" })]) await expect(over(row).matching.manualMatch(12, { workoutId: null }, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
  });

  it("chooses among free strength workouts near the session", async () => {
    const { matching } = over(session({ matchedWorkoutId: 50 }), [watch(), watch({ id: 46, type: "Stair Climbing" }), watch({ id: 47, matchedDiarySession: { id: 99 } }), watch({ id: 50 })]);
    expect((await matching.listMatchCandidates(12, 7)).map(({ id }) => id)).toEqual([45]);
    expect(await over(session({ webStartedAt: null })).matching.listMatchCandidates(12, 7)).toEqual([]);
    await expect(over(null).matching.listMatchCandidates(12, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
  });
});

describe("the end of the wait", () => {
  it("closes each session on its own and skips the one that was linked meanwhile", async () => {
    const { repo, matching } = over(session());
    repo.listExpiredPendingMatchSessionIds.mockResolvedValue([12, 13, 14]);
    repo.applyMatchResult.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new TrainingConcurrentMutationError()).mockResolvedValueOnce(undefined);
    expect(await matching.expirePendingMatchWaits(7, at("23:00"), 60_000)).toBe(2);
    expect(repo.materializeAccounting.mock.calls.map(([input]) => input.sessionId)).toEqual([12, 14]);
    repo.applyMatchResult.mockRejectedValueOnce(new Error("database is down"));
    await expect(matching.expirePendingMatchWaits(7)).rejects.toThrow("database is down");
  });

  it("shows only waits that already last long", () => {
    const { repo, matching } = over(null);
    matching.listMatchAttention({ profileId: 7, limit: 5 });
    matching.countMatchAttention(7);
    expect(repo.listMatchAttention).toHaveBeenCalledWith({ profileId: 7, limit: 5, offset: undefined, longPendingBefore: expect.any(Date) });
    expect(repo.countMatchAttention).toHaveBeenCalledWith({ profileId: 7, longPendingBefore: expect.any(Date) });
  });
});
