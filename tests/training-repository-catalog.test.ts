import { describe, expect, it, vi } from "vitest";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { TrainingRepository } from "@/modules/training/training.repository";
import { fakeDatabase } from "./helpers/training-records";

describe("TrainingRepository canonical catalog reads", () => {
  it("fills only missing canonical rows and preserves existing catalog identities", async () => {
    const identities = CANONICAL_EXERCISE_IDENTITIES;
    const existing = [
      {
        id: 100, name: identities[0]!.displayName, stableKey: identities[0]!.stableKey,
        isActive: true, archivedAt: null, muscleMapping: null, currentLoadAccountingConfig: null,
      },
      {
        id: 101, name: "Renamed exercise", stableKey: identities[1]!.stableKey,
        isActive: false, archivedAt: null, muscleMapping: null, currentLoadAccountingConfig: null,
      },
      {
        id: 102, name: identities[2]!.displayName, stableKey: null,
        isActive: true, archivedAt: null, muscleMapping: null, currentLoadAccountingConfig: null,
      },
    ];
    const additions = identities.slice(3).map((identity, index) => ({
      id: index + 200,
      name: identity.displayName,
      stableKey: identity.stableKey,
      isActive: true,
      archivedAt: null,
      muscleMapping: null,
      currentLoadAccountingConfig: null,
    }));
    const custom = {
      id: 999, name: "Custom exercise", stableKey: null,
      isActive: true, archivedAt: null, muscleMapping: null, currentLoadAccountingConfig: null,
    };
    const persisted = [...existing, ...additions];
    const findMany = vi.fn()
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(persisted)
      .mockResolvedValueOnce([...persisted.filter((row) => row.isActive), custom])
      .mockResolvedValueOnce(persisted)
      .mockResolvedValueOnce([...persisted, custom]);
    const createMany = vi.fn().mockResolvedValue({ count: additions.length });
    const repository = new TrainingRepository({
      exerciseCatalog: { findMany, createMany },
    } as never);

    const activeRows = await repository.listCatalog({ profileId: 42 });
    const allRows = await repository.listCatalog({ profileId: 42, activeOnly: false });

    expect(createMany).toHaveBeenCalledOnce();
    expect(createMany).toHaveBeenCalledWith({
      data: identities.slice(3).map(({ displayName, stableKey }) => ({
        profileId: 42, name: displayName, stableKey, isActive: true,
      })),
      skipDuplicates: true,
    });
    expect(activeRows.some(({ name }) => name === "Renamed exercise")).toBe(false);
    expect(allRows).toHaveLength(identities.length + 1);
    expect(allRows.find(({ id }) => id === 101)).toMatchObject({
      name: "Renamed exercise", stableKey: identities[1]!.stableKey, isActive: false,
    });
    expect(allRows.find(({ id }) => id === 102)).toMatchObject({
      name: identities[2]!.displayName, stableKey: null,
    });
    expect(allRows.find(({ id }) => id === custom.id)).toMatchObject({ name: custom.name, stableKey: null });
    expect(createMany).toHaveBeenCalledOnce();
  });
});

describe("catalog identities that disagree", () => {
  const [first, second] = CANONICAL_EXERCISE_IDENTITIES;
  const row = (id: number, name: string, stableKey: string | null) => ({ id, name, stableKey, isActive: true });
  it.each([
    ["two rows with one key", [row(1, "a", first.stableKey), row(2, "b", first.stableKey)], "duplicate identity"],
    ["the key and the name on different rows", [row(1, "a", first.stableKey), row(2, first.displayName, null)], "conflict"],
    ["the name taken by another key", [row(1, first.displayName, second.stableKey)], "conflict"],
    ["a new row that did not appear", [], "conflict while adding"],
  ])("stop the read: %s", async (_, rows, message) => {
    await expect(new TrainingRepository(fakeDatabase({ exerciseCatalog: { findMany: rows } }) as never).listCatalog({ profileId: 7 })).rejects.toThrow(message);
  });

  it("are filled in one by one without renaming what the person has", async () => {
    const existing = [row(1, "Моя назва", first.stableKey), row(2, second.displayName, null)];
    const db = fakeDatabase({ exerciseCatalog: {
      findFirst: ({ where }: { where: { stableKey?: string; name?: string } }) => existing.find((item) => where.stableKey ? item.stableKey === where.stableKey : item.name === where.name) ?? null,
      findMany: CANONICAL_EXERCISE_IDENTITIES.map((item, index) => ({ ...row(index + 1, item.displayName, item.stableKey), archivedAt: null, muscleMapping: null, currentLoadAccountingConfig: null })),
    } });
    await new TrainingRepository(db as never).ensureCanonicalExerciseCatalog(7);
    expect(db.exerciseCatalog!.update).toHaveBeenCalledTimes(1);
    expect(db.exerciseCatalog!.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { stableKey: second.stableKey } });
    expect(db.exerciseCatalog!.create).toHaveBeenCalledTimes(CANONICAL_EXERCISE_IDENTITIES.length - 2);
    const taken = fakeDatabase({ exerciseCatalog: { findFirst: ({ where }: { where: { name?: string } }) => where.name ? row(3, first.displayName, "other_key") : null } });
    await expect(new TrainingRepository(taken as never).ensureCanonicalExerciseCatalog(7)).rejects.toThrow("stableKey conflict");
  });
});

describe("the load rule of a catalog exercise", () => {
  it("is a new version each time, can be cleared, and stays within the profile", async () => {
    const db = fakeDatabase({ exerciseCatalog: { findFirst: { id: 7 } }, exerciseLoadConfiguration: { create: { id: 70 } } });
    const repository = new TrainingRepository(db as never);
    expect(await repository.setCatalogLoadAccountingConfig({ catalogId: 7, profileId: 1, config: { sides: 2 }, configVersion: "v2" })).toBe(true);
    expect(db.exerciseCatalog!.update).toHaveBeenLastCalledWith({ where: { profileId_id: { profileId: 1, id: 7 } }, data: { currentLoadAccountingConfigId: 70 } });
    expect(await repository.setCatalogLoadAccountingConfig({ catalogId: 7, profileId: 1, config: null })).toBe(true);
    expect(db.exerciseCatalog!.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { currentLoadAccountingConfigId: null } }));
    expect(await new TrainingRepository(fakeDatabase() as never).setCatalogLoadAccountingConfig({ catalogId: 7, profileId: 2, config: null })).toBe(false);
  });
});
