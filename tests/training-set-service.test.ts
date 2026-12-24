import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { SessionExerciseNotFoundError, SessionNotFoundError, SetCreateOperationTombstonedError, SetCreateOperationUnresolvedError, SetNotFoundError, SetValidationError, TrainingConcurrentMutationError } from "@/modules/training/training.errors";
import { TrainingSetService } from "@/modules/training/training-set.service";
import { at, setRow } from "./helpers/training-records";

const made = { id: 501, setNumber: 1 };
const sessionOf = (overrides: Record<string, unknown> = {}) => ({ id: 12, status: "ACTIVE", entryMode: "LIVE", matchedWorkout: null, ...overrides });
const exercise = (session = sessionOf(), overrides: Record<string, unknown> = {}) => ({ id: 31, resistanceType: "EXTERNAL_WEIGHT", sourceExerciseCatalogId: 7, snapshotExerciseName: "Жим", session, ...overrides });
const storedSet = (session = sessionOf(), resistanceType = "EXTERNAL_WEIGHT") => ({ ...setRow({ weightKg: 20 }), sessionExercise: { id: 31, resistanceType, session } });
const taken = () => new Prisma.PrismaClientKnownRequestError("taken", { code: "P2002", clientVersion: "test" });
const over = (given: Record<string, unknown> = {}) => {
  const answers: Record<string, unknown> = { resolveSetCreateOperation: { state: "NOT_FOUND" }, findSessionExercise: exercise(), createSet: made, updateSet: made, rejectSetCreateOperation: { state: "REJECTED" }, findSetForSession: storedSet(), getSession: null, deleteSet: true, listExerciseHistory: [], ...given };
  const repo = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, vi.fn().mockResolvedValue(answer)]));
  return { repo, sets: new TrainingSetService(repo as never) };
};
const input = { reps: 10, weightKg: 20 };
const outcomes: Array<[string, new () => Error]> = [["TOMBSTONED", SetCreateOperationTombstonedError], ["REJECTED", TrainingConcurrentMutationError], ["PENDING", SetCreateOperationUnresolvedError]];

describe("recording a set", () => {
  it("stamps a live set with the time and leaves a manual one without it", async () => {
    const live = over();
    expect(await live.sets.createSet(12, 31, { ...input, comment: "легко", loadAccountingOverride: null }, 7, "op")).toBe(made);
    expect(live.repo.createSet).toHaveBeenCalledWith(expect.objectContaining({ operationId: "op", expectedSessionStatus: "ACTIVE", completedAt: expect.any(Date), loadAccountingOverride: null }));
    const manual = over({ findSessionExercise: exercise(sessionOf({ status: "COMPLETED", entryMode: "MANUAL_RETROSPECTIVE" })) });
    await manual.sets.createSet(12, 31, input, 7);
    expect(manual.repo.createSet).toHaveBeenCalledWith(expect.objectContaining({ completedAt: null, operationId: expect.any(String) }));
    const timed = over();
    await timed.sets.createSet(12, 31, { ...input, completedAt: at("08:10").toISOString(), restBeforeSeconds: 60, loadAccountingOverride: { loadedSides: 1 } } as never, 7);
    expect(timed.repo.createSet).toHaveBeenCalledWith(expect.objectContaining({ completedAt: at("08:10"), restBeforeSeconds: 60 }));
  });

  it("returns the set of an earlier request with the same key", async () => {
    const { repo, sets } = over({ resolveSetCreateOperation: { state: "COMMITTED", set: made } });
    expect(await sets.createSet(12, 31, input, 7, "op")).toBe(made);
    expect(await sets.getSetCreateOperation("op", 7)).toEqual({ state: "COMMITTED", set: made });
    expect(repo.createSet).not.toHaveBeenCalled();
  });

  it.each(outcomes)("an earlier request that is %s stops the new one", async (state, error) => {
    await expect(over({ resolveSetCreateOperation: { state } }).sets.createSet(12, 31, input, 7, "op")).rejects.toBeInstanceOf(error);
  });

  it("refuses wrong values and remembers the refusal of a named request", async () => {
    const wrong = { reps: 10, bandNominalResistanceKg: 5 };
    const named = over();
    await expect(named.sets.createSet(12, 31, wrong as never, 7, "op")).rejects.toBeInstanceOf(SetValidationError);
    expect(named.repo.rejectSetCreateOperation).toHaveBeenCalledTimes(1);
    const unnamed = over();
    await expect(unnamed.sets.createSet(12, 31, wrong as never, 7)).rejects.toBeInstanceOf(SetValidationError);
    expect(unnamed.repo.rejectSetCreateOperation).not.toHaveBeenCalled();
    expect(await over({ rejectSetCreateOperation: { state: "COMMITTED", set: made } }).sets.createSet(12, 31, wrong as never, 7, "op")).toBe(made);
    await expect(over({ rejectSetCreateOperation: { state: "PENDING" } }).sets.createSet(12, 31, wrong as never, 7, "op")).rejects.toBeInstanceOf(SetCreateOperationUnresolvedError);
  });

  it("refuses a load rule that is broken or of another kind of exercise", async () => {
    await expect(over().sets.createSet(12, 31, { ...input, loadAccountingOverride: { loadedSides: 9 } } as never, 7)).rejects.toThrow("invalid load accounting override");
    await expect(over({ findSessionExercise: exercise(sessionOf(), { resistanceType: "BODYWEIGHT" }) }).sets.createSet(12, 31, { reps: 10, loadAccountingOverride: { assistanceLoadKg: 5 } } as never, 7)).rejects.toThrow("does not match");
  });

  it("needs an exercise of a known session", async () => {
    await expect(over({ findSessionExercise: null }).sets.createSet(12, 31, input, 7)).rejects.toBeInstanceOf(SessionExerciseNotFoundError);
    await expect(over({ findSessionExercise: exercise(sessionOf({ status: "OTHER" })) }).sets.createSet(12, 31, input, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(over({ createSet: null }).sets.createSet(12, 31, input, 7)).rejects.toBeInstanceOf(SetCreateOperationTombstonedError);
    await expect(over({ createSet: { state: "REJECTED" } }).sets.createSet(12, 31, input, 7)).rejects.toBeInstanceOf(TrainingConcurrentMutationError);
  });

  it("looks at who won when the same key was written at the same moment", async () => {
    const race = (after: unknown) => {
      const { repo, sets } = over();
      repo.createSet!.mockRejectedValue(taken());
      repo.resolveSetCreateOperation!.mockResolvedValueOnce({ state: "NOT_FOUND" }).mockResolvedValueOnce(after);
      return sets.createSet(12, 31, input, 7, "op");
    };
    expect(await race({ state: "COMMITTED", set: made })).toBe(made);
    for (const [state, error] of outcomes) await expect(race({ state })).rejects.toBeInstanceOf(error);
    await expect(race({ state: "NOT_FOUND" })).rejects.toThrow("setNumber already exists");
    const down = over();
    down.repo.createSet!.mockRejectedValue(new Error("database is down"));
    await expect(down.sets.createSet(12, 31, input, 7)).rejects.toThrow("database is down");
  });
});

describe("changing a recorded set", () => {
  it("sends only what the person changed", async () => {
    const { repo, sets } = over();
    expect(await sets.updateSet(12, 501, { reps: 12, completedAt: null, rir: 1 }, 7)).toBe(made);
    expect(repo.updateSet).toHaveBeenCalledWith({ setId: 501, sessionId: 12, profileId: 7, reps: 12, rir: 1, comment: undefined, completedAt: null, loadAccountingOverride: undefined });
    await sets.updateSet(12, 501, { weightKg: 25, completedAt: at("08:20").toISOString(), restBeforeSeconds: 30, loadAccountingOverride: { loadedSides: 1 } } as never, 7);
    expect(repo.updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ weightKg: 25, completedAt: at("08:20"), restBeforeSeconds: 30, loadAccountingOverride: { loadedSides: 1 } }));
  });

  it("refuses values that the kind of load does not have", async () => {
    await expect(over().sets.updateSet(12, 501, { bandNominalResistanceKg: 5 } as never, 7)).rejects.toBeInstanceOf(SetValidationError);
    await expect(over().sets.updateSet(12, 501, { loadAccountingOverride: { loadedSides: 9 } } as never, 7)).rejects.toThrow("invalid load accounting override");
    const body = { ...storedSet(sessionOf(), "BODYWEIGHT"), weightKg: null };
    await expect(over({ findSetForSession: body }).sets.updateSet(12, 501, { loadAccountingOverride: { assistanceLoadKg: 5 } } as never, 7)).rejects.toThrow("does not match");
    const band = { ...storedSet(sessionOf(), "RESISTANCE_BAND"), weightKg: null, bandNominalResistanceKg: new Prisma.Decimal(5) };
    expect(await over({ findSetForSession: band }).sets.updateSet(12, 501, { loadAccountingOverride: null }, 7)).toBe(made);
  });

  it("does not find a set of another session or one deleted meanwhile", async () => {
    for (const given of [{ findSetForSession: null }, { updateSet: null }]) await expect(over(given).sets.updateSet(12, 501, { reps: 1 }, 7)).rejects.toBeInstanceOf(SetNotFoundError);
    await expect(over({ findSetForSession: storedSet(sessionOf({ status: "OTHER" })) }).sets.updateSet(12, 501, { reps: 1 }, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
  });
});

describe("reading and deleting sets", () => {
  it("deletes an own set and tells a missing set from a missing session", async () => {
    const { repo, sets } = over();
    expect(await sets.deleteSet(12, 501, 7)).toEqual({ deleted: true });
    expect(repo.deleteSet).toHaveBeenCalledWith(501, 12, 7);
    await expect(over({ findSetForSession: null }).sets.deleteSet(12, 501, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(over({ findSetForSession: null, getSession: { status: "COMPLETED" } }).sets.deleteSet(12, 501, 7)).rejects.toBeInstanceOf(SetNotFoundError);
  });

  it("returns one set and the history of its exercise without this session", async () => {
    const { repo, sets } = over();
    expect(await sets.getSetForSession(12, 501, 7)).toMatchObject({ id: 501, sessionExerciseId: 31, reps: 10, weightKg: 20, completedAt: at("08:10").toISOString() });
    expect(await over({ findSetForSession: null }).sets.getSetForSession(12, 501, 7)).toBeNull();
    const bare = { ...setRow({ weightKg: null, bandNominalResistanceKg: 5, completedAt: null, comment: "легко", loadAccountingOverride: { loadedSides: 1 } }), sessionExercise: { id: 31 } };
    expect(await over({ findSetForSession: bare }).sets.getSetForSession(12, 501, 7)).toMatchObject({ weightKg: null, bandNominalResistanceKg: 5, completedAt: null, comment: "легко", loadAccountingOverride: { loadedSides: 1 } });
    await sets.getExerciseHistory(12, 31, 7);
    expect(repo.listExerciseHistory).toHaveBeenCalledWith({ profileId: 7, excludeSessionId: 12, catalogId: 7, snapshotExerciseName: "Жим" });
    await expect(over({ findSessionExercise: null }).sets.getExerciseHistory(12, 31, 7)).rejects.toBeInstanceOf(SessionExerciseNotFoundError);
  });
});
