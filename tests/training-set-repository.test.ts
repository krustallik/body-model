import { beforeEach, describe, expect, it, vi } from "vitest";
import { at, fakeDatabase, sessionRow, setRow } from "./helpers/training-records";

const { block, invalidateEnergy, enqueue } = vi.hoisted(() => ({ block: vi.fn(), invalidateEnergy: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/modules/model-episodes/profile-lifecycle", () => ({ lockProfileLifecycle: vi.fn(), blockUnifiedPublication: block }));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({ invalidateActiveEnergySourcesInTransactionV1: invalidateEnergy }));
vi.mock("@/modules/training/training-refresh-queue", () => ({ enqueueTrainingSourceChangeInTransaction: enqueue }));

import { SetCreateOperationConflictError, SetCreateOperationTombstonedError, SetCreateOperationUnresolvedError, TrainingConcurrentMutationError } from "@/modules/training/training.errors";
import { TrainingSetRepository } from "@/modules/training/training-set.repository";

const operation = (overrides: Record<string, unknown> = {}) => ({ payloadVersion: 1, payloadDigest: "d", sessionId: 12, exerciseId: 31, state: "COMMITTED", canonicalSetId: 501, ...overrides });
const exercise = (session: Record<string, unknown> = {}) => ({ id: 31, sessionId: 12, resistanceType: "EXTERNAL_WEIGHT", session: { status: "ACTIVE", entryMode: "LIVE", ...session } });
const input = { profileId: 7, operationId: "op", payloadDigest: "d", sessionId: 12, sessionExerciseId: 31, expectedResistanceType: "EXTERNAL_WEIGHT" as const, reps: 10, weightKg: 20, bandNominalResistanceKg: null, completedAt: at("08:10") };
const over = (given: Parameters<typeof fakeDatabase>[0]) => { const db = fakeDatabase({ strengthDiarySession: { findUnique: sessionRow() }, ...given }); return { db, sets: new TrainingSetRepository(db as never) }; };
beforeEach(() => vi.clearAllMocks());

describe("adding a set once", () => {
  it("numbers it after the last one and remembers the operation", async () => {
    const { db, sets } = over({ strengthSessionExercise: { findFirst: exercise() }, strengthSet: { aggregate: { _max: { setNumber: 2 } }, create: setRow({ setNumber: 3 }) } });
    expect(await sets.createSet({ ...input, comment: "  легко " })).toMatchObject({ id: 501, setNumber: 3, weightKg: 20 });
    expect(db.strengthSet!.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ setNumber: 3, comment: "легко", rir: null }) }));
    expect(db.trainingSetCreateOperation!.update).toHaveBeenCalledWith(expect.objectContaining({ data: { state: "COMMITTED", canonicalSetId: 501 } }));
  });

  it("answers a repeated request with the set it already made", async () => {
    const { db, sets } = over({ trainingSetCreateOperation: { findUnique: operation() }, strengthSet: { findFirst: setRow() } });
    expect(await sets.createSet(input)).toMatchObject({ id: 501 });
    expect(db.strengthSet!.create).not.toHaveBeenCalled();
  });

  it("does not bring back a set deleted meanwhile", async () => {
    const { db, sets } = over({ trainingSetCreateOperation: { findUnique: operation() } });
    expect(await sets.createSet(input)).toBeNull();
    expect(db.trainingSetCreateOperation!.update).toHaveBeenCalledWith(expect.objectContaining({ data: { state: "TOMBSTONED" } }));
  });

  it.each([
    ["another payload", { payloadDigest: "other" }, SetCreateOperationConflictError],
    ["a deleted set", { state: "TOMBSTONED" }, SetCreateOperationTombstonedError],
    ["a refused request", { state: "REJECTED" }, TrainingConcurrentMutationError],
    ["an unfinished request", { state: "PENDING", canonicalSetId: null }, SetCreateOperationUnresolvedError],
  ])("refuses the key of %s", async (_, row, error) => {
    await expect(over({ trainingSetCreateOperation: { findUnique: operation(row) } }).sets.createSet(input)).rejects.toBeInstanceOf(error);
  });

  it.each([
    ["the session was finished", { expectedSessionStatus: "ACTIVE" }, exercise({ status: "COMPLETED" })],
    ["the session is of another kind", { expectedEntryMode: "RETROSPECTIVE" }, exercise()],
    ["the kind of load changed", { expectedResistanceType: "BODYWEIGHT" as const }, exercise()],
  ])("writes a lasting refusal when %s", async (_, expected, found) => {
    const { db, sets } = over({ strengthSessionExercise: { findFirst: found } });
    expect(await sets.createSet({ ...input, ...expected })).toEqual({ state: "REJECTED" });
    expect(db.trainingSetCreateOperation!.create).toHaveBeenCalledWith({ data: expect.objectContaining({ operationId: "op", state: "REJECTED" }) });
    expect(db.strengthSet!.create).not.toHaveBeenCalled();
  });

  it("fails on an exercise of another profile", async () => {
    await expect(over({}).sets.createSet(input)).rejects.toThrow("session exercise not found");
  });
});

describe("what became of a request", () => {
  const key = { profileId: 7, operationId: "op", payloadDigest: "d", sessionId: 12, exerciseId: 31 };
  it.each([
    ["deleted", { state: "TOMBSTONED" }, "TOMBSTONED"], ["refused", { state: "REJECTED" }, "REJECTED"], ["unfinished", { state: "PENDING", canonicalSetId: null }, "PENDING"],
    ["made", {}, "COMMITTED"], ["made and then deleted", { canonicalSetId: 999 }, "TOMBSTONED"],
  ])("%s", async (_, row, state) => {
    const given = { trainingSetCreateOperation: { findUnique: operation(row) }, strengthSet: { findFirst: ({ where }: { where: { id: number } }) => where.id === 501 ? setRow() : null } };
    expect(await over(given).sets.resolveSetCreateOperation(key)).toMatchObject({ state });
    expect(await over(given).sets.rejectSetCreateOperation(key)).toMatchObject({ state });
  });

  it("refuses the key with other contents", async () => {
    const given = { trainingSetCreateOperation: { findUnique: operation() } };
    await expect(over(given).sets.resolveSetCreateOperation({ ...key, sessionId: 13 })).rejects.toBeInstanceOf(SetCreateOperationConflictError);
    await expect(over(given).sets.rejectSetCreateOperation({ ...key, exerciseId: 32 })).rejects.toBeInstanceOf(SetCreateOperationConflictError);
  });

  it("writes a refusal only for an own exercise", async () => {
    expect(await over({}).sets.resolveSetCreateOperation(key)).toEqual({ state: "NOT_FOUND" });
    expect(await over({}).sets.rejectSetCreateOperation(key)).toEqual({ state: "NOT_FOUND" });
    const { db, sets } = over({ strengthSessionExercise: { findFirst: { id: 31 } } });
    expect(await sets.rejectSetCreateOperation(key)).toEqual({ state: "REJECTED" });
    expect(db.trainingSetCreateOperation!.create).toHaveBeenCalledWith({ data: expect.objectContaining({ state: "REJECTED" }) });
  });
});

describe("changing a set", () => {
  const change = async (values: Record<string, unknown>, row = setRow({ rir: 2, bandNominalResistanceKg: 5, comment: "легко", restBeforeSeconds: 60 })) => {
    const { db, sets } = over({ strengthSet: { findFirst: { ...row, sessionExercise: { sessionId: 12 } }, update: row } });
    const result = await sets.updateSet({ setId: 501, sessionId: 12, profileId: 7, ...values });
    return { db, result, written: db.strengthSet!.update!.mock.calls[0]?.[0]?.data, recounted: db.strengthDiarySession!.update!.mock.calls.length > 0 };
  };

  it("writes nothing when every value is the same", async () => {
    const { result, written } = await change({ reps: 10, weightKg: 20, bandNominalResistanceKg: 5, rir: 2, restBeforeSeconds: 60, comment: " легко ", completedAt: at("08:10"), loadAccountingOverride: null });
    expect(result).toMatchObject({ id: 501 });
    expect(written).toBeUndefined();
  });

  it.each([["repetitions", { reps: 11 }], ["weight", { weightKg: 22.5 }], ["a removed weight", { weightKg: null }], ["band", { bandNominalResistanceKg: 7 }], ["a removed band", { bandNominalResistanceKg: null }], ["a load rule", { loadAccountingOverride: { sides: 2 } }]])("counts the load again after %s", async (_, values) => {
    const { written, recounted } = await change(values);
    expect(written).toMatchObject(values);
    expect(recounted).toBe(true);
  });

  it("keeps the load after a new time, reserve, rest or comment", async () => {
    const time = await change({ completedAt: at("08:20") });
    expect(time.recounted).toBe(false);
    expect(invalidateEnergy).toHaveBeenCalledTimes(1);
    const reserve = await change({ rir: 1 });
    expect(reserve.recounted).toBe(false);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(await change({ comment: "  ", restBeforeSeconds: 90, completedAt: null })).toMatchObject({ written: { comment: null, restBeforeSeconds: 90, completedAt: null }, recounted: false });
  });

  it("does not touch a set of another profile", async () => {
    const { db, sets } = over({});
    expect(await sets.updateSet({ setId: 501, sessionId: 12, profileId: 7, reps: 1 })).toBeNull();
    expect(await sets.deleteSet(501, 12, 7)).toBe(false);
    expect(db.strengthSet!.update).not.toHaveBeenCalled();
    expect(db.strengthSet!.delete).not.toHaveBeenCalled();
  });

  it("deletes a set and closes the request that made it", async () => {
    const { db, sets } = over({ strengthSet: { findFirst: { id: 501 } } });
    expect(await sets.deleteSet(501, 12, 7)).toBe(true);
    expect(db.trainingSetCreateOperation!.updateMany).toHaveBeenCalledWith({ where: { profileId: 7, canonicalSetId: 501, state: "COMMITTED" }, data: { state: "TOMBSTONED" } });
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ operationKind: "training_child_delete", affectedSetIds: [501], publicationBlockSourceKeys: ["training-delete-set:12:501"] }));
  });
});

describe("earlier results of an exercise", () => {
  it("come newest first by the time of the event, found by name when the exercise left the catalog", async () => {
    const row = (sessionId: number, session: Record<string, unknown>) => ({ sessionId, resistanceType: "EXTERNAL_WEIGHT", session: { webStartedAt: null, createdAt: at("07:00"), program: null, matchedWorkout: null, ...session }, sets: [setRow({ weightKg: 20, bandNominalResistanceKg: 5 })] });
    const { db, sets } = over({ strengthSessionExercise: { findMany: [row(3, {}), row(4, {}), row(2, { matchedWorkout: { startAt: at("09:00") }, program: { name: "Верх" } }), row(1, { webStartedAt: at("08:00") })] } });
    const history = await sets.listExerciseHistory({ profileId: 7, excludeSessionId: 12, catalogId: null, snapshotExerciseName: "Жим", limit: 50 });
    expect(history.map((entry) => entry.sessionId)).toEqual([2, 1, 4, 3]);
    expect(history[0]).toMatchObject({ programName: "Верх", sets: [{ weightKg: 20, bandNominalResistanceKg: 5, completedAt: at("08:10").toISOString() }] });
    expect(db.strengthSessionExercise!.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 160, where: expect.objectContaining({ snapshotExerciseName: "Жим", sessionId: { not: 12 } }) }));
  });
});
