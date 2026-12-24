import { beforeEach, describe, expect, it, vi } from "vitest";
import { at, fakeDatabase, sessionRow, setRow, workoutRow } from "./helpers/training-records";

const { enqueue } = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/modules/model-episodes/profile-lifecycle", () => ({ lockProfileLifecycle: vi.fn(), blockUnifiedPublication: vi.fn() }));
vi.mock("@/modules/activity/active-energy-invalidation", () => ({ invalidateActiveEnergySourcesInTransactionV1: vi.fn() }));
vi.mock("@/modules/training/training-refresh-queue", () => ({ enqueueTrainingSourceChangeInTransaction: enqueue }));

import { ExerciseHasSetsError, TrainingConcurrentMutationError } from "@/modules/training/training.errors";
import { TrainingSessionExerciseRepository } from "@/modules/training/training-session-exercise.repository";

const ids = { profileId: 7, sessionId: 12 };
const over = (given: Parameters<typeof fakeDatabase>[0]) => { const db = fakeDatabase(given); return { db, exercises: new TrainingSessionExerciseRepository(db as never) }; };
/** The order a call left behind: the last sortOrder written for every exercise. */
const order = (db: ReturnType<typeof fakeDatabase>) => {
  const last = new Map<number, number>();
  for (const [{ where, data }] of db.strengthSessionExercise!.update!.mock.calls) if (data.sortOrder !== undefined) last.set(where.id, data.sortOrder);
  return [...last].sort((left, right) => left[1] - right[1]).map(([id]) => id);
};
beforeEach(() => vi.clearAllMocks());

describe("adding an exercise to a session", () => {
  const added = { ...ids, sourceExerciseCatalogId: 7, snapshotExerciseName: "Жим", plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT" as const, muscleMappingSnapshot: null, loadAccountingConfigSnapshot: null, orderedExerciseIds: [31, 32] };
  const given = { strengthDiarySession: { findFirst: { id: 12 } }, exerciseCatalog: { findFirst: { id: 7 } }, strengthSessionExercise: { findMany: [{ id: 31 }, { id: 32 }], create: { id: 33 } } };

  it("appends it by default and pushes the others down when a place is given", async () => {
    const end = over(given);
    expect(await end.exercises.addSessionExercise(added)).toEqual({ exerciseId: 33, revision: 4 });
    expect(end.db.strengthSessionExercise!.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sortOrder: 2, origin: "EXTRA" }) }));
    const middle = over(given);
    await middle.exercises.addSessionExercise({ ...added, order: 1, origin: "PLANNED" });
    expect(middle.db.strengthSessionExercise!.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sortOrder: 1, origin: "PLANNED" }) }));
    expect(order(middle.db)).toEqual([31, 32]);
  });

  it("refuses another profile's session or exercise and an outdated list", async () => {
    await expect(over({}).exercises.addSessionExercise(added)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    await expect(over({ strengthDiarySession: { findFirst: { id: 12 } } }).exercises.addSessionExercise(added)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    await expect(over(given).exercises.addSessionExercise({ ...added, orderedExerciseIds: [31] })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });
});

describe("changing an exercise of a session", () => {
  const current = { plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT", sortOrder: 0, sets: [setRow({ weightKg: 20 })] };
  const given = (exercise: unknown = current) => ({
    strengthDiarySession: { findFirst: { accountingInputRevision: 2, revision: 3 } }, strengthSet: { findMany: [{ id: 501 }] },
    strengthSessionExercise: { findFirst: exercise, findMany: [{ id: 31 }, { id: 32 }, { id: 33 }] },
  });
  const change = { ...ids, exerciseId: 31, expectedAccountingInputRevision: 2, orderedExerciseIds: [31, 32, 33] };

  it("writes nothing when nothing differs", async () => {
    const { db, exercises } = over(given());
    expect(await exercises.updateSessionExercise({ ...change, plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT", order: 0, clearBandNominalResistanceKg: true })).toBe(3);
    expect(db.strengthDiarySession!.update).not.toHaveBeenCalled();
  });

  it("moves it to the asked place", async () => {
    const { db, exercises } = over(given());
    await exercises.updateSessionExercise({ ...change, order: 1 });
    expect(order(db)).toEqual([32, 31, 33]);
    expect(db.strengthDiarySession!.update).toHaveBeenCalledWith(expect.objectContaining({ data: { revision: { increment: 1 } } }));
  });

  it("drops the weights that a new kind of load makes meaningless and counts the load again", async () => {
    const { db, exercises } = over(given());
    await exercises.updateSessionExercise({ ...change, resistanceType: "BODYWEIGHT", plannedSets: 4, clearWeightKg: true, clearBandNominalResistanceKg: true });
    expect(db.strengthSessionExercise!.update).toHaveBeenCalledWith({ where: { id: 31 }, data: { plannedSets: 4, resistanceType: "BODYWEIGHT" } });
    expect(db.strengthSet!.updateMany).toHaveBeenCalledWith({ where: { id: { in: [501] }, sessionExerciseId: 31 }, data: { weightKg: null, bandNominalResistanceKg: null } });
    expect(db.strengthDiarySession!.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountingInputRevision: { increment: 1 }, currentSnapshotRevision: null }) }));
  });

  it("refuses a change made on an older version or on a missing exercise", async () => {
    await expect(over(given()).exercises.updateSessionExercise({ ...change, plannedSets: 5, expectedAccountingInputRevision: 1 })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    await expect(over(given(null)).exercises.updateSessionExercise({ ...change, plannedSets: 5 })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });
});

describe("removing and ordering", () => {
  it("removes an exercise without sets and closes the gap", async () => {
    const { db, exercises } = over({ strengthDiarySession: { findUnique: sessionRow() }, strengthSessionExercise: { findFirst: { id: 32 }, findMany: ({ select }: { select: { sets?: unknown } }) => [31, 32, 33].map((id) => ({ id, ...(select.sets ? { sets: [] } : {}) })) } });
    expect(await exercises.deleteSessionExercise({ ...ids, exerciseId: 32, orderedExerciseIds: [31, 32, 33] })).toBe(4);
    expect(order(db)).toEqual([31, 33]);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ operationKind: "training_exercise_deleted", affectedExerciseIds: [31, 32, 33] }));
  });

  it("never removes an exercise that has sets, or one that is not there", async () => {
    const withSets = over({ strengthSessionExercise: { findFirst: { id: 32 } }, strengthSet: { count: 1 } });
    await expect(withSets.exercises.deleteSessionExercise({ ...ids, exerciseId: 32, orderedExerciseIds: [31, 32] })).rejects.toBeInstanceOf(ExerciseHasSetsError);
    expect(withSets.db.strengthSessionExercise!.delete).not.toHaveBeenCalled();
    await expect(over({}).exercises.deleteSessionExercise({ ...ids, exerciseId: 32, orderedExerciseIds: [] })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });

  it("writes a new order once and refuses a list that is not of this session", async () => {
    const given = { strengthDiarySession: { findFirst: { id: 12, revision: 3 } }, strengthSessionExercise: { findMany: [{ id: 31 }, { id: 32 }] } };
    const same = over(given);
    expect(await same.exercises.reorderSessionExercises({ ...ids, orderedExerciseIds: [31, 32] })).toBe(3);
    expect(same.db.strengthSessionExercise!.update).not.toHaveBeenCalled();
    const swapped = over(given);
    expect(await swapped.exercises.reorderSessionExercises({ ...ids, orderedExerciseIds: [32, 31] })).toBe(4);
    expect(order(swapped.db)).toEqual([32, 31]);
    for (const wrong of [[31], [31, 31], [31, 99]]) await expect(over(given).exercises.reorderSessionExercises({ ...ids, orderedExerciseIds: wrong })).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });

  it("counts a change of the session itself", async () => {
    const { db, exercises } = over({});
    expect(await exercises.incrementSessionRevision(12, 7)).toBe(4);
    expect(db.strengthDiarySession!.update).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId_id: { profileId: 7, id: 12 } } }));
  });
});

describe("another program for a session", () => {
  const keep = { exerciseId: 31, sortOrder: 0, plannedSets: 4, plannedRepsMin: 6, plannedRepsMax: 8, plannedRir: 2, origin: "PLANNED" as const };
  const add = { sourceExerciseCatalogId: 7, snapshotExerciseName: "Тяга", sortOrder: 1, plannedSets: 3, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, resistanceType: "EXTERNAL_WEIGHT" as const, origin: "PLANNED" as const, muscleMappingSnapshot: { stableKey: "pull_up" }, loadAccountingConfigSnapshot: null };
  const change = { ...ids, fromProgramId: 4, fromProgramVersionId: 40, toProgramId: 5, toProgramVersionId: 50, plan: { keep: [keep], add: [add] } };
  const given = (session: Record<string, unknown> = {}) => ({
    strengthDiarySession: { findFirst: sessionRow({ status: "ACTIVE", ...session }) }, trainingProgramVersion: { findFirst: { id: 50 } }, exerciseCatalog: { findMany: [{ id: 7 }] },
    strengthSessionExercise: { findMany: [{ id: 31, sets: [{ id: 501 }] }] },
  });

  it("keeps the exercises with their sets, adds the new ones and leaves a record", async () => {
    const { db, exercises } = over(given({ matchedWorkoutId: 45, matchedWorkout: workoutRow() }));
    expect(await exercises.changeSessionProgram(change as never)).toBe(4);
    expect(db.strengthSessionExercise!.create).toHaveBeenCalledWith({ data: expect.objectContaining({ snapshotExerciseName: "Тяга", sortOrder: 1 }) });
    expect(db.strengthSessionExercise!.update).toHaveBeenCalledWith({ where: { id: 31 }, data: expect.objectContaining({ plannedSets: 4, origin: "PLANNED" }) });
    expect(db.strengthDiaryProgramChange!.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fromProgramId: 4, toProgramVersionId: 50 }) });
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      operationKind: "training_active_session_program_changed", affectedSetIds: [501], oldEventInstants: [at("08:05").toISOString()], oldModelDates: ["2026-10-12"],
      oldSourceIdentity: expect.objectContaining({ programId: 4, workoutSourceIdentity: "garmin:45" }), newSourceIdentity: expect.objectContaining({ programId: 5, revision: 4 }),
    }));
  });

  it("refuses when the session, the version, an exercise or the catalog is not as expected", async () => {
    await expect(over(given({ programId: 9 })).exercises.changeSessionProgram(change as never)).rejects.toThrow("session not found");
    await expect(over({ ...given(), trainingProgramVersion: {} }).exercises.changeSessionProgram(change as never)).rejects.toThrow("target program version");
    await expect(over(given()).exercises.changeSessionProgram({ ...change, plan: { keep: [keep, keep], add: [] } } as never)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
    await expect(over({ ...given(), exerciseCatalog: {} }).exercises.changeSessionProgram(change as never)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });
});
