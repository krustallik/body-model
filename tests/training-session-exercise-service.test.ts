import { describe, expect, it, vi } from "vitest";
import { catalogResistanceType, legacyConfigForStableKey, persistedJson, stableJson, validatedProgramSnapshot } from "@/modules/training/exercise-load-snapshot";
import type { LoadConfigV1 } from "@/modules/training/load-accounting-v1";
import { CatalogExerciseNotFoundError, ExerciseHasSetsError, ProgramNotFoundError, ProgramVersionNotFoundError, ResistanceChangeBlockedError, SessionExerciseNotFoundError, SessionNotEditableError, SessionNotFoundError, SetValidationError } from "@/modules/training/training.errors";
import { TrainingSessionExerciseService } from "@/modules/training/training-session-exercise.service";

const bodyweight: LoadConfigV1 = { schemaVersion: 1, configVersion: "own-1", inventoryCount: 1, loadedSides: 2, execution: "simultaneous", equipment: { equipmentId: "bar", setupId: "own" }, accountingKind: "bodyweight-reference-per-movement", resistanceType: "bodyweight", loadInput: "bodyweight-reference", repsMeaning: "per-movement" };
const line = (id: number, setCount = 0) => ({ id, sourceExerciseCatalogId: id, snapshotExerciseName: `Вправа ${id}`, sortOrder: id - 31, plannedSets: 3, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, resistanceType: "EXTERNAL_WEIGHT", origin: "PLANNED", _count: { sets: setCount } });
const edit = (overrides: Record<string, unknown> = {}) => ({ id: 12, status: "ACTIVE", programId: 4, programVersionId: 40, accountingInputRevision: 2, exercises: [line(31, 1), line(32)], ...overrides });
const catalog = (overrides: Record<string, unknown> = {}) => ({ id: 7, name: "Жим гантелей сидячи", stableKey: "seated_dumbbell_press", currentLoadAccountingConfig: null, ...overrides });
const version = (id = 50) => ({ id: 5, version: { id, exercises: [{ exerciseCatalog: { id: 31, name: "Жим", stableKey: "seated_dumbbell_press" }, sortOrder: 0, plannedSets: 4, plannedRepsMin: 6, plannedRepsMax: 8, plannedRir: 2, resistanceType: "EXTERNAL_WEIGHT", loadAccountingConfigSnapshot: null }] } });
const result = { id: 12, revision: 4 };
const over = (given: Record<string, unknown> = {}) => {
  const answers: Record<string, unknown> = { findSessionForEdit: edit(), findCatalogByIds: [catalog()], loadProgramVersion: version(), findSessionExerciseDetail: { id: 31, resistanceType: "EXTERNAL_WEIGHT", sets: [] }, getSession: result, addSessionExercise: {}, updateSessionExercise: 4, deleteSessionExercise: 4, reorderSessionExercises: 4, changeSessionProgram: 4, ...given };
  const repo = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, vi.fn().mockResolvedValue(answer)]));
  return { repo, exercises: new TrainingSessionExerciseService(repo as never) };
};

describe("an exercise added to one session", () => {
  it("copies its name, kind of load and load rule from the catalog", async () => {
    const { repo, exercises } = over();
    expect(await exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT", order: 1 }, 7)).toBe(result);
    expect(repo.addSessionExercise).toHaveBeenCalledWith(expect.objectContaining({ snapshotExerciseName: "Жим гантелей сидячи", resistanceType: "EXTERNAL_WEIGHT", origin: "EXTRA", order: 1, orderedExerciseIds: [31, 32], loadAccountingConfigSnapshot: legacyConfigForStableKey("seated_dumbbell_press") }));
  });

  it("uses the person's own load rule for an own exercise", async () => {
    const { repo, exercises } = over({ findCatalogByIds: [catalog({ stableKey: null, currentLoadAccountingConfig: { configVersion: "own-1", configuration: bodyweight } })], findSessionForEdit: edit({ programId: null }) });
    await exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 0 }, 7);
    expect(repo.addSessionExercise).toHaveBeenCalledWith(expect.objectContaining({ resistanceType: "BODYWEIGHT", plannedSets: 0, loadAccountingConfigSnapshot: bodyweight }));
  });

  it("refuses a rule that is damaged, of another version or of another kind than the exercise", async () => {
    const add = (row: Record<string, unknown>, input: Record<string, unknown> = {}) => over({ findCatalogByIds: [catalog(row)] }).exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 3, ...input } as never, 7);
    await expect(add({ currentLoadAccountingConfig: { configVersion: "own-1", configuration: {} } })).rejects.toThrow("configuration is invalid");
    await expect(add({ currentLoadAccountingConfig: { configVersion: "own-2", configuration: bodyweight } })).rejects.toThrow("configuration is invalid");
    await expect(add({ currentLoadAccountingConfig: { configVersion: "own-1", configuration: bodyweight } })).rejects.toThrow("do not match");
    await expect(add({}, { resistanceType: "BODYWEIGHT" })).rejects.toThrow("must match its catalog entry");
    await expect(over({ findCatalogByIds: [] }).exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 3 }, 7)).rejects.toBeInstanceOf(CatalogExerciseNotFoundError);
  });

  it("has planned sets only in a session made from a program", async () => {
    await expect(over().exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 0 }, 7)).rejects.toThrow("require a positive planned set count");
    await expect(over({ findSessionForEdit: edit({ programId: null }) }).exercises.addSessionExercise(12, { catalogId: 7, plannedSets: 3 }, 7)).rejects.toThrow("do not have planned set counts");
    await expect(over().exercises.updateSessionExercise(12, 31, { plannedSets: 0 }, 7)).rejects.toThrow("require a positive planned set count");
    await expect(over({ findSessionForEdit: edit({ programId: null }) }).exercises.updateSessionExercise(12, 31, { plannedSets: 3 }, 7)).rejects.toThrow("do not have planned set counts");
  });
});

describe("changing the exercises of a session", () => {
  it("passes the version that the person saw", async () => {
    const { repo, exercises } = over();
    expect(await exercises.updateSessionExercise(12, 31, { plannedSets: 5, order: 1 }, 7)).toBe(result);
    expect(repo.updateSessionExercise).toHaveBeenCalledWith({ profileId: 7, sessionId: 12, exerciseId: 31, plannedSets: 5, order: 1, expectedAccountingInputRevision: 2, orderedExerciseIds: [31, 32] });
    await expect(over().exercises.updateSessionExercise(12, 31, { resistanceType: "BODYWEIGHT" }, 7)).rejects.toBeInstanceOf(ResistanceChangeBlockedError);
    await expect(over({ findSessionExerciseDetail: null }).exercises.updateSessionExercise(12, 31, { order: 1 }, 7)).rejects.toBeInstanceOf(SessionExerciseNotFoundError);
  });

  it("deletes only an exercise without sets and orders only the whole list", async () => {
    const { repo, exercises } = over();
    expect(await exercises.deleteSessionExercise(12, 31, undefined, 7)).toBe(result);
    expect(await exercises.reorderSessionExercises(12, { exerciseIds: [32, 31] }, 7)).toBe(result);
    expect(repo.reorderSessionExercises).toHaveBeenCalledWith({ profileId: 7, sessionId: 12, orderedExerciseIds: [32, 31] });
    for (const exerciseIds of [[31], [31, 31], [31, 99]]) await expect(exercises.reorderSessionExercises(12, { exerciseIds }, 7)).rejects.toBeInstanceOf(SessionExerciseNotFoundError);
    await expect(over({ findSessionExerciseDetail: null }).exercises.deleteSessionExercise(12, 31, {}, 7)).rejects.toBeInstanceOf(SessionExerciseNotFoundError);
    await expect(over({ findSessionExerciseDetail: { id: 31, sets: [{ id: 501 }] } }).exercises.deleteSessionExercise(12, 31, {}, 7)).rejects.toBeInstanceOf(ExerciseHasSetsError);
  });

  it("needs a session of this person in a known status, for every change", async () => {
    const calls: Array<(service: TrainingSessionExerciseService) => Promise<unknown>> = [
      (service) => service.changeSessionProgram(12, { programId: 5 }, 7), (service) => service.addSessionExercise(12, { catalogId: 7, plannedSets: 3 }, 7), (service) => service.updateSessionExercise(12, 31, { order: 1 }, 7),
      (service) => service.deleteSessionExercise(12, 31, {}, 7), (service) => service.reorderSessionExercises(12, { exerciseIds: [] }, 7),
    ];
    for (const call of calls) {
      await expect(call(over({ findSessionForEdit: null }).exercises)).rejects.toBeInstanceOf(SessionNotFoundError);
      await expect(call(over({ findSessionForEdit: edit({ status: "OTHER" }) }).exercises)).rejects.toBeInstanceOf(SessionNotEditableError);
    }
    await expect(over({ getSession: null }).exercises.updateSessionExercise(12, 31, { order: 1 }, 7)).rejects.toBeInstanceOf(SessionNotFoundError);
  });
});

describe("another program for a session", () => {
  it("keeps what was recorded and writes nothing for the same version", async () => {
    const { repo, exercises } = over();
    expect(await exercises.changeSessionProgram(12, { programId: 5 }, 7)).toBe(result);
    expect(repo.loadProgramVersion).toHaveBeenCalledWith({ programId: 5, programVersionId: null, profileId: 7 });
    expect(repo.changeSessionProgram).toHaveBeenCalledWith(expect.objectContaining({ fromProgramId: 4, toProgramId: 5, toProgramVersionId: 50, plan: expect.objectContaining({ keep: expect.arrayContaining([expect.objectContaining({ exerciseId: 31, plannedSets: 4 })]) }) }));
    const same = over({ findSessionForEdit: edit({ programId: 5, programVersionId: 50 }) });
    await same.exercises.changeSessionProgram(12, { programId: 5 }, 7);
    expect(same.repo.changeSessionProgram).not.toHaveBeenCalled();
  });

  it("needs a session with a program and a version that exists", async () => {
    const change = (given: Record<string, unknown>) => over(given).exercises.changeSessionProgram(12, { programId: 5, programVersionId: 50 }, 7);
    await expect(change({ findSessionForEdit: edit({ programId: null }) })).rejects.toBeInstanceOf(SetValidationError);
    await expect(change({ loadProgramVersion: null })).rejects.toBeInstanceOf(ProgramNotFoundError);
    await expect(change({ loadProgramVersion: { id: 5, version: null } })).rejects.toBeInstanceOf(ProgramVersionNotFoundError);
  });
});

describe("the load rule copied with an exercise", () => {
  it("comes from the stored copy, or from the known exercise when there is none", () => {
    expect(validatedProgramSnapshot(bodyweight, null)).toEqual(bodyweight);
    expect(validatedProgramSnapshot(null, "pull_up")).toEqual(legacyConfigForStableKey("pull_up"));
    expect(validatedProgramSnapshot(undefined, null)).toBeNull();
    expect(() => validatedProgramSnapshot({ schemaVersion: 9 }, null)).toThrow("snapshot is invalid");
    expect([persistedJson(null), persistedJson(bodyweight)]).toEqual([null, bodyweight]);
  });

  it("gives the kind of load of an own exercise", () => {
    expect(catalogResistanceType("pull_up", null)).toBe("BODYWEIGHT");
    expect(catalogResistanceType(null, bodyweight)).toBe("BODYWEIGHT");
    expect(catalogResistanceType(null, { ...bodyweight, resistanceType: "band-nominal" } as never)).toBe("RESISTANCE_BAND");
    expect(catalogResistanceType(null, null)).toBe("EXTERNAL_WEIGHT");
  });

  it("compares equal whatever the order of its fields", () => {
    expect(stableJson({ b: [1, { d: null, c: "x" }], a: true })).toBe(stableJson({ a: true, b: [1, { c: "x", d: null }] }));
    expect(stableJson({ a: 1 })).not.toBe(stableJson({ a: 2 }));
  });
});
