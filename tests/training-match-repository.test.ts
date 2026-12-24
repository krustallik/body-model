import { beforeEach, describe, expect, it, vi } from "vitest";
import { at, fakeDatabase, sessionRow, workoutRow } from "./helpers/training-records";

const { rebase, invalidateEnergy, enqueue } = vi.hoisted(() => ({ rebase: vi.fn(), invalidateEnergy: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/modules/model-episodes/profile-lifecycle", () => ({ lockProfileLifecycle: vi.fn(), blockUnifiedPublication: vi.fn() }));
vi.mock("@/modules/training/rebase-current-accounting-snapshot", () => ({ rebaseCurrentAccountingSnapshotTimestamp: rebase }));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({ invalidateActiveEnergySourcesInTransactionV1: invalidateEnergy }));
vi.mock("@/modules/training/training-refresh-queue", () => ({ enqueueTrainingSourceChangeInTransaction: enqueue }));

import { TrainingConcurrentMutationError } from "@/modules/training/training.errors";
import { TrainingMatchRepository } from "@/modules/training/training-match.repository";

const over = (session: unknown, workouts = [workoutRow()]) => {
  const db = fakeDatabase({
    strengthDiarySession: { findFirst: session, findUnique: session },
    workout: { findUnique: ({ where }: { where: { profileId_id: { id: number } } }) => workouts.find((row) => row.id === where.profileId_id.id) ?? null },
  });
  return { db, matches: new TrainingMatchRepository(db as never), written: () => db.strengthDiarySession!.update!.mock.calls[0]?.[0]?.data };
};
const linked = { profileId: 7, sessionId: 12, matchStatus: "MATCHED" as const, matchMethod: "AUTO" as const, matchedWorkoutId: 45, matchedAt: at("10:00") };
const unlinked = { ...linked, matchStatus: "UNMATCHED" as const, matchMethod: "MANUAL" as const, matchedWorkoutId: null };
beforeEach(() => vi.clearAllMocks());

describe("linking a session to a watch workout", () => {
  it("takes the time of the workout and keeps the load of the same day", async () => {
    const { matches, written } = over(sessionRow());
    await matches.applyMatchResult({ ...linked, deadlineMode: "health-fast" });
    expect(written()).toEqual({ matchStatus: "MATCHED", matchMethod: "AUTO", matchedWorkoutId: 45, matchedAt: at("10:00"), effectiveAccountingAt: at("08:05") });
    expect(rebase).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ effectiveLocalDate: "2026-10-12" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ operationKind: "training_match_relocated", deadlineMode: "health-fast", affectedWorkoutIds: [45], newSourceIdentity: expect.objectContaining({ workoutSourceIdentity: "garmin:45" }) }));
  });

  it("counts the load again when the workout is on another day, and names both days", async () => {
    const { matches, written } = over(sessionRow({ accountingTimeZone: null, accountingTimeZoneProvenance: null }), [workoutRow({ startAt: new Date("2026-10-14T08:00:00.000Z"), endAt: new Date("2026-10-14T09:00:00.000Z") })]);
    await matches.applyMatchResult(linked);
    expect(written()).toMatchObject({ accountingInputRevision: { increment: 1 }, currentSnapshotRevision: null });
    expect(rebase).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ oldModelDates: ["2026-10-12"], newModelDates: ["2026-10-14"] }));
  });

  it("returns to the session's own time when the link is removed", async () => {
    const { matches, written } = over(sessionRow({ matchedWorkoutId: 45, matchedWorkout: workoutRow(), matchStatus: "MATCHED", matchMethod: "AUTO", matchedAt: at("10:00"), effectiveAccountingAt: at("08:05") }));
    await matches.applyMatchResult(unlinked);
    expect(written()).toMatchObject({ matchedWorkoutId: null, effectiveAccountingAt: at("08:00") });
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ oldEventInstants: [at("08:05").toISOString()], newEventInstants: [at("08:00").toISOString()], affectedWorkoutIds: [45] }));
  });

  it("asks for no recalculation when nothing changed or the session still runs", async () => {
    const same = sessionRow({ matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedAt: at("10:00") });
    await over(same).matches.applyMatchResult(unlinked);
    expect(invalidateEnergy).not.toHaveBeenCalled();
    await over(sessionRow({ status: "ACTIVE", effectiveAccountingAt: null })).matches.applyMatchResult(linked);
    expect(invalidateEnergy).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses when the person linked it in another window, and ignores another profile's session", async () => {
    const { db, matches } = over(sessionRow());
    for (const seen of [{ matchStatus: "UNMATCHED" }, { matchMethod: "MANUAL" }, { matchedWorkoutId: 46 }]) {
      await expect(matches.applyMatchResult({ ...linked, expectedCurrentMatch: { matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null, ...seen } as never })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    }
    await over(null).matches.applyMatchResult(linked);
    expect(db.strengthDiarySession!.update).not.toHaveBeenCalled();
  });

  it("stops waiting only for a finished live session that still waits", async () => {
    const expire = (row: Parameters<typeof sessionRow>[0]) => { const { matches } = over(sessionRow(row)); return matches.applyMatchResult({ ...unlinked, matchMethod: null, matchedAt: null, pendingMatchExpiryBefore: at("23:00") }); };
    await expect(expire({})).resolves.toBeUndefined();
    for (const row of [{ status: "ACTIVE" }, { entryMode: "RETROSPECTIVE" }, { matchStatus: "MATCHED" }, { matchMethod: "MANUAL" }, { matchedWorkoutId: 45 }, { webEndedAt: null }, { webEndedAt: new Date("2026-10-13T09:00:00.000Z") }]) {
      await expect(expire(row)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    }
  });
});

describe("sessions whose wait for the watch is over", () => {
  it("are found per profile, only finished live ones without a link", async () => {
    const waiting = { status: "COMPLETED", entryMode: "LIVE", matchStatus: "PENDING", matchedWorkoutId: null, webEndedAt: { lte: at("23:00") } };
    const db = fakeDatabase({ strengthDiarySession: { findMany: [{ profileId: 7, id: 12 }] } });
    const matches = new TrainingMatchRepository(db as never);
    expect(await matches.listProfilesWithExpiredPendingMatches(at("23:00"))).toEqual([7]);
    expect(db.strengthDiarySession!.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: waiting }));
    expect(await matches.listExpiredPendingMatchSessionIds(7, at("23:00"))).toEqual([12]);
    expect(db.strengthDiarySession!.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { ...waiting, profileId: 7 }, take: 100 }));
  });

  it("lists what needs an answer within sane limits", async () => {
    const { exercises: _exercises, ...row } = sessionRow({ matchStatus: "AMBIGUOUS" });
    const db = fakeDatabase({ strengthDiarySession: { findMany: [{ ...row, exercises: [] }] } });
    expect(await new TrainingMatchRepository(db as never).listMatchAttention({ profileId: 7, limit: 5000, offset: -1 })).toMatchObject([{ id: 12, matchStatus: "AMBIGUOUS" }]);
    expect(db.strengthDiarySession!.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100, skip: 0 }));
  });
});
