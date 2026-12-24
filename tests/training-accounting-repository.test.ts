import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetailRecord } from "@/modules/training/session-records";
import { at, exerciseRow, fakeDatabase, sessionRow, setRow, workoutRow } from "./helpers/training-records";

const { lock, block, rebase, invalidateEnergy, enqueue, mass, lease, assertLease } = vi.hoisted(() => ({
  lock: vi.fn(), block: vi.fn(), rebase: vi.fn(), invalidateEnergy: vi.fn(), enqueue: vi.fn(), mass: vi.fn(), lease: vi.fn(), assertLease: vi.fn(),
}));
vi.mock("@/modules/model-episodes/profile-lifecycle", () => ({ lockProfileLifecycle: lock, blockUnifiedPublication: block }));
vi.mock("@/modules/training/rebase-current-accounting-snapshot", () => ({ rebaseCurrentAccountingSnapshotTimestamp: rebase }));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({ invalidateActiveEnergySourcesInTransactionV1: invalidateEnergy }));
vi.mock("@/modules/training/training-refresh-queue", () => ({ enqueueTrainingSourceChangeInTransaction: enqueue }));
vi.mock("@/modules/training/session-mass-reference", () => ({ resolveSessionHistoricalMassReferenceV1: mass, resolveStrengthEnergyMassReferenceV1: vi.fn() }));
vi.mock("@/modules/training/training-refresh-worker-context", () => ({ getTrainingRefreshWorkerLease: lease, assertTrainingRefreshWorkerLeaseInTransaction: assertLease }));

import { StaleAccountingCandidateError, TrainingAccountingRepository } from "@/modules/training/training-accounting.repository";

/** One stored session with its snapshots and operations, enough to publish and read back. */
function stored(session: SessionDetailRecord) {
  const state = { session, snapshots: [] as Array<Record<string, unknown>>, operations: [] as Array<Record<string, unknown>> };
  const db = fakeDatabase({
    strengthDiarySession: {
      findFirst: () => ({ ...state.session }),
      findUnique: () => ({ ...state.session }),
      update: ({ data }: { data: Record<string, unknown> }) => {
        const current = state.snapshots.find((row) => row.snapshotRevision === data.currentSnapshotRevision);
        state.session = { ...state.session, ...data, ...(current ? { currentAccountingSnapshot: current } : {}) } as SessionDetailRecord;
        return state.session;
      },
      updateMany: ({ data }: { data: Record<string, unknown> }) => {
        const active = state.session.status === "ACTIVE";
        if (active) state.session = { ...state.session, ...data } as SessionDetailRecord;
        return { count: active ? 1 : 0 };
      },
    },
    strengthSessionAccountingSnapshot: {
      create: ({ data }: { data: Record<string, unknown> }) => { state.snapshots.push(data); return data; },
      findMany: () => [...state.snapshots].reverse(),
      aggregate: () => ({ _max: { snapshotRevision: state.snapshots.length || null } }),
    },
    strengthSessionAccountingOperation: {
      create: ({ data }: { data: Record<string, unknown> }) => { state.operations.push(data); return data; },
      findUnique: ({ where }: { where: { sessionId_idempotencyKey: { idempotencyKey: string } } }) => state.operations.find((row) => row.idempotencyKey === where.sessionId_idempotencyKey.idempotencyKey) ?? null,
    },
  });
  return { state, db, repository: new TrainingAccountingRepository(db as never) };
}
const ids = { sessionId: 12, profileId: 7 };
const bodyweight = { status: "observed", valueKg: 70, localDate: "2026-10-12", source: "apple-health-shortcut", sourceId: "day:1" };
const pullUps = exerciseRow({ resistanceType: "BODYWEIGHT", snapshotExerciseName: "Підтягування", sourceExerciseCatalog: { stableKey: "pull_up" }, sets: [setRow({ weightKg: null })] });

beforeEach(() => { vi.clearAllMocks(); lease.mockReturnValue(undefined); mass.mockResolvedValue(bodyweight); });

describe("publishing the load of a session", () => {
  it("writes one snapshot, and an unchanged session is not written again", async () => {
    const { state, db, repository } = stored(sessionRow());
    expect(await repository.materializeAccounting(ids)).toBe(1);
    expect(state.session.currentSnapshotRevision).toBe(1);
    expect(state.snapshots[0]).toMatchObject({ sessionId: 12, effectiveLocalDate: "2026-10-12", timeZone: "UTC", accountingInputRevision: 2 });

    const writes = state.operations.length;
    expect(await repository.materializeAccounting(ids)).toBe(1);
    expect(state.snapshots).toHaveLength(1);
    expect(state.operations).toHaveLength(writes);
    expect(db.strengthDiarySession!.update).toHaveBeenCalledTimes(1);
  });

  it("keeps the body weight of the first snapshot until a refresh asks for it again", async () => {
    const { state, repository } = stored(sessionRow({ exercises: [pullUps] }));
    await repository.materializeAccounting(ids);
    state.session = { ...state.session, accountingInputRevision: 3, currentSnapshotRevision: null };
    mass.mockResolvedValue({ ...bodyweight, valueKg: 71 });
    await repository.materializeAccounting(ids);
    expect(state.snapshots.map((row) => (row.payload as { massReference: { valueKg: number } }).massReference.valueKg)).toEqual([70, 70]);
    await repository.materializeAccounting({ ...ids, mode: "refresh" });
    expect((state.snapshots[2]!.payload as { massReference: { valueKg: number } }).massReference.valueKg).toBe(71);
  });

  it("answers a repeated key with the first result and refuses the key for another request", async () => {
    const { state, repository } = stored(sessionRow());
    expect(await repository.materializeAccounting({ ...ids, idempotencyKey: "k" })).toBe(1);
    expect(await repository.materializeAccounting({ ...ids, idempotencyKey: "k" })).toBe(1);
    expect(await repository.materializeAccounting({ ...ids, idempotencyKey: "later" })).toBe(1);
    expect(state.operations.map((row) => row.idempotencyKey)).toEqual(["k", "later"]);
    await expect(repository.materializeAccounting({ ...ids, idempotencyKey: "k", mode: "refresh" })).rejects.toThrow("different request");
    state.operations[0]!.status = "PENDING";
    await expect(repository.materializeAccounting({ ...ids, idempotencyKey: "k" })).rejects.toThrow("not complete");
  });

  it("finishes a live session at its last set", async () => {
    const { state, repository } = stored(sessionRow({ status: "ACTIVE", webEndedAt: null }));
    await repository.materializeAccounting({ ...ids, finalizeAt: at("11:00"), expectedLastSetAt: at("08:10"), deadlineMode: "training-debounce" });
    expect(state.session).toMatchObject({ status: "COMPLETED", webEndedAt: at("08:10"), currentSnapshotRevision: 1 });
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ affectedSessionIds: [12], deadlineMode: "training-debounce" }));
  });

  it("finishes a session whose snapshot is already current without a second snapshot", async () => {
    const { state, repository } = stored(sessionRow({ status: "ACTIVE", webEndedAt: null }));
    await repository.materializeAccounting(ids);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await repository.materializeAccounting({ ...ids, finalizeAt: at("11:00") })).toBe(1);
    expect(state.snapshots).toHaveLength(1);
    expect(state.session.status).toBe("COMPLETED");
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("does not finish a session that got another set, or has none", async () => {
    const late = stored(sessionRow({ status: "ACTIVE", exercises: [exerciseRow({ sets: [setRow(), setRow({ id: 502, setNumber: 2, completedAt: at("08:40") })] })] }));
    await expect(late.repository.materializeAccounting({ ...ids, finalizeAt: at("11:00"), expectedLastSetAt: at("08:10") })).rejects.toBeInstanceOf(StaleAccountingCandidateError);
    const empty = stored(sessionRow({ status: "ACTIVE", exercises: [exerciseRow({ sets: [] })] }));
    await expect(empty.repository.materializeAccounting({ ...ids, finalizeAt: at("11:00") })).rejects.toBeInstanceOf(StaleAccountingCandidateError);
    expect([late.state.session.status, empty.state.session.status]).toEqual(["ACTIVE", "ACTIVE"]);
  });

  it("drops the result when the session changed while it was calculated", async () => {
    const { state, db, repository } = stored(sessionRow());
    db.strengthSessionAccountingSnapshot!.findMany!.mockImplementation(async () => { state.session = { ...state.session, accountingInputRevision: 9 }; return []; });
    await expect(repository.materializeAccounting(ids)).rejects.toBeInstanceOf(StaleAccountingCandidateError);
    expect(state.snapshots).toHaveLength(0);
  });

  it("leaves the record of a weight refresh to the worker that already owns it", async () => {
    lease.mockReturnValue({ profileId: 7 });
    const { repository } = stored(sessionRow());
    await repository.materializeAccounting({ ...ids, mode: "refresh", dependentHealthDate: "2026-10-12" });
    expect(assertLease).toHaveBeenCalledWith(expect.anything(), 7);
    expect(enqueue).not.toHaveBeenCalled();
    expect(invalidateEnergy).toHaveBeenCalled();
  });

  it("refuses a session of another profile and a broken time zone", async () => {
    await expect(new TrainingAccountingRepository(fakeDatabase() as never).materializeAccounting(ids)).rejects.toThrow("session not found");
    await expect(stored(sessionRow({ accountingTimeZone: "Nowhere/City" })).repository.materializeAccounting(ids)).rejects.toThrow("timezone is invalid");
  });
});

describe("moving a session in time", () => {
  it("keeps the calculation within the same day and only moves its time", async () => {
    const { state, repository } = stored(sessionRow({ status: "ACTIVE", currentSnapshotRevision: 1 }));
    await repository.updateAccountingContext({ ...ids, effectiveAccountingAt: at("09:30") });
    expect(state.session).toMatchObject({ effectiveAccountingAt: at("09:30"), accountingInputRevision: 2, currentSnapshotRevision: 1 });
    expect(rebase).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ effectiveLocalDate: "2026-10-12" }));
    expect(invalidateEnergy).not.toHaveBeenCalled();
  });

  it("names both days when a finished session goes to another day", async () => {
    const { db, repository } = stored(sessionRow({ matchedWorkoutId: null }));
    await repository.updateAccountingContext({ ...ids, effectiveAccountingAt: new Date("2026-10-14T08:00:00.000Z") });
    expect(db.strengthDiarySession!.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountingInputRevision: { increment: 1 }, currentSnapshotRevision: null }) }));
    expect(rebase).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ operationKind: "accounting_context_relocated", oldModelDates: ["2026-10-12"], newModelDates: ["2026-10-14"] }));
  });

  it("counts the linked watch workout as the time of the event", async () => {
    const { repository } = stored(sessionRow({ matchedWorkoutId: 45, matchedWorkout: workoutRow(), matchedAt: at("10:00") }));
    await repository.updateAccountingContext({ ...ids, timeZone: "Europe/Kyiv" });
    expect(invalidateEnergy).toHaveBeenCalledWith(expect.objectContaining({ aliases: [{ sourceType: "strength-session", sourceId: "12" }, { sourceType: "workout", sourceId: "45" }] }));
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ oldEventInstants: [at("08:05").toISOString()], newSourceIdentity: { accountingTimeZone: "Europe/Kyiv", workoutSourceIdentity: "garmin:45" } });
  });

  it("writes nothing when nothing changes and refuses a missing session", async () => {
    const { db, repository } = stored(sessionRow());
    await repository.updateAccountingContext({ ...ids, effectiveAccountingAt: at("08:00") });
    expect(db.strengthDiarySession!.update).not.toHaveBeenCalled();
    await expect(new TrainingAccountingRepository(fakeDatabase() as never).updateAccountingContext(ids)).rejects.toThrow("session not found");
  });
});

describe("the answer about how hard a session was", () => {
  const answer = (rows: Record<string, unknown>) => new TrainingAccountingRepository(fakeDatabase({ strengthDiarySession: rows }) as never).recordCompletedSessionLoadAssessment({ ...ids, assessment: "LIGHTER" });
  it("is saved once and never replaced", async () => {
    expect(await answer({ updateMany: { count: 1 } })).toEqual({ saved: true, assessment: "LIGHTER" });
    expect(await answer({ updateMany: { count: 0 }, findFirst: { status: "COMPLETED", sessionLoadAssessment: "NOT_LIGHTER" } })).toEqual({ saved: false, assessment: "NOT_LIGHTER" });
    expect(await answer({ updateMany: { count: 0 }, findFirst: { status: "ACTIVE", sessionLoadAssessment: null } })).toBeNull();
  });
});

describe("the sessions behind the water estimate", () => {
  it("change their fingerprint with a set and take the time of the linked workout", async () => {
    const read = async (row: SessionDetailRecord) => (await new TrainingAccountingRepository(fakeDatabase({ strengthDiarySession: { findMany: [row] } }) as never).listCompletedTransientWaterSourcesV2(7))[0]!;
    const before = await read(sessionRow());
    const more = await read(sessionRow({ exercises: [exerciseRow({ sets: [setRow({ reps: 11 })] })] }));
    const linked = await read(sessionRow({ matchedWorkoutId: 45, matchedWorkout: workoutRow() }));
    expect((await read(sessionRow())).sourceDependencyFingerprint).toBe(before.sourceDependencyFingerprint);
    expect(new Set([before, more, linked].map((row) => row.sourceDependencyFingerprint)).size).toBe(3);
    expect(before.canonicalEventInstant).toEqual(at("08:00"));
    expect(linked.canonicalEventInstant).toEqual(at("08:05"));
  });
});
