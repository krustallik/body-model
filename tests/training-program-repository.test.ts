import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  trainingProgram: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  trainingProgramVersion: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
  transaction: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    trainingProgram: mocks.trainingProgram,
    trainingProgramVersion: mocks.trainingProgramVersion,
    $transaction: mocks.transaction,
  },
}));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { TrainingProgramRepository } from "@/modules/training/training-program.repository";

const repository = new TrainingProgramRepository(prisma as never);
const createdAt = new Date("2026-12-01T10:00:00.000Z");

function programRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    name: "Base program",
    archivedAt: null,
    currentVersionId: null,
    createdAt,
    updatedAt: createdAt,
    currentVersion: null,
    ...overrides,
  };
}

describe("TrainingProgramRepository", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((work: (tx: unknown) => unknown) => work(prisma));
  });

  it("returns null for a missing program and uses empty defaults for an empty current version", async () => {
    mocks.trainingProgram.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(programRow({ currentVersion: { id: 21, versionNumber: 3, exercises: [] } }));

    await expect(repository.getProgram(7, 42)).resolves.toBeNull();
    await expect(repository.getProgram(7, 42)).resolves.toMatchObject({
      id: 7,
      currentVersionNumber: 3,
      exercises: [],
    });
    expect(mocks.trainingProgram.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { id: 7, profileId: 42 },
    }));
  });

  it("preserves a program with no current version and maps exercise snapshots", async () => {
    mocks.trainingProgram.findFirst
      .mockResolvedValueOnce(programRow())
      .mockResolvedValueOnce(programRow({
        currentVersion: {
          id: 22,
          versionNumber: 1,
          exercises: [{
            id: 12,
            exerciseCatalogId: 91,
            sortOrder: 0,
            plannedSets: 3,
            plannedRepsMin: 8,
            plannedRepsMax: 10,
            plannedRir: null,
            resistanceType: "BODYWEIGHT",
            loadAccountingConfigSnapshot: null,
            exerciseCatalog: { id: 91, name: "Push up" },
          }],
        },
      }));

    await expect(repository.getProgram(7, 42)).resolves.toMatchObject({
      currentVersionNumber: null,
      exercises: [],
    });
    await expect(repository.getProgram(7, 42)).resolves.toMatchObject({
      exercises: [{
        id: 12,
        catalogId: 91,
        catalogName: "Push up",
        loadAccountingConfigSnapshot: null,
      }],
    });
  });

  it("creates a version with database null for absent JSON and reads it back", async () => {
    mocks.trainingProgram.create.mockResolvedValue({ id: 7 });
    mocks.trainingProgramVersion.create.mockResolvedValue({ id: 21 });
    mocks.trainingProgram.findFirst.mockResolvedValue(programRow({
      currentVersionId: 21,
      currentVersion: { id: 21, versionNumber: 1, exercises: [] },
    }));

    const result = await repository.createProgramWithVersion({
      profileId: 42,
      name: "Base program",
      exercises: [{
        exerciseCatalogId: 91,
        sortOrder: 0,
        plannedSets: 3,
        plannedRepsMin: 8,
        plannedRepsMax: 10,
        plannedRir: null,
        resistanceType: "BODYWEIGHT",
        loadAccountingConfigSnapshot: null,
      }],
    });

    expect(result.currentVersionNumber).toBe(1);
    expect(mocks.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        versionNumber: 1,
        exercises: { create: [expect.objectContaining({ loadAccountingConfigSnapshot: Prisma.DbNull })] },
      }),
    }));
    expect(mocks.trainingProgram.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { currentVersionId: 21 },
    }));
  });

  it("reports a failed post-create read instead of returning a partial program", async () => {
    mocks.trainingProgram.create.mockResolvedValue({ id: 7 });
    mocks.trainingProgramVersion.create.mockResolvedValue({ id: 21 });
    mocks.trainingProgram.findFirst.mockResolvedValue(null);

    await expect(repository.createProgramWithVersion({
      profileId: 42,
      name: "Base program",
      exercises: [],
    })).rejects.toThrow("created program missing after write");
  });

  it("returns null when the program is missing during version update", async () => {
    mocks.trainingProgram.findFirst.mockResolvedValue(null);

    await expect(repository.updateProgramWithNewVersion({ programId: 7, profileId: 42 })).resolves.toBeNull();
    expect(mocks.trainingProgramVersion.create).not.toHaveBeenCalled();
  });

  it("copies prior exercises into a new version when replacements are omitted", async () => {
    const priorExercise = {
      exerciseCatalogId: 91,
      sortOrder: 2,
      plannedSets: 4,
      plannedRepsMin: 6,
      plannedRepsMax: 8,
      plannedRir: 2,
      resistanceType: "WEIGHTED" as const,
      loadAccountingConfigSnapshot: { source: "saved" },
    };
    mocks.trainingProgram.findFirst
      .mockResolvedValueOnce(programRow({ currentVersion: { versionNumber: 4, exercises: [priorExercise] } }))
      .mockResolvedValueOnce(programRow({
        currentVersionId: 21,
        currentVersion: { id: 21, versionNumber: 5, exercises: [] },
      }));
    mocks.trainingProgramVersion.create.mockResolvedValue({ id: 21 });

    const result = await repository.updateProgramWithNewVersion({ programId: 7, profileId: 42 });

    expect(result?.currentVersionNumber).toBe(5);
    expect(mocks.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        versionNumber: 5,
        exercises: { create: [expect.objectContaining({
          sortOrder: 2,
          plannedSets: 4,
          exerciseCatalog: { connect: { profileId_id: { profileId: 42, id: 91 } } },
          loadAccountingConfigSnapshot: { source: "saved" },
        })] },
      }),
    }));
  });

  it("creates the first version with no exercises when the program has no current version", async () => {
    mocks.trainingProgram.findFirst
      .mockResolvedValueOnce(programRow())
      .mockResolvedValueOnce(programRow({ currentVersionId: 21, currentVersion: { id: 21, versionNumber: 1, exercises: [] } }));
    mocks.trainingProgramVersion.create.mockResolvedValue({ id: 21 });

    const result = await repository.updateProgramWithNewVersion({ programId: 7, profileId: 42 });

    expect(result?.currentVersionNumber).toBe(1);
    expect(mocks.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ versionNumber: 1, exercises: { create: [] } }),
    }));
  });

  it("archives only an existing unarchived program and leaves an archived one unchanged", async () => {
    const archivedAt = new Date("2026-12-02T10:00:00.000Z");
    mocks.trainingProgram.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 7, archivedAt })
      .mockResolvedValueOnce(programRow({ archivedAt }));

    await expect(repository.archiveProgram(7, 42, archivedAt)).resolves.toBeNull();
    await expect(repository.archiveProgram(7, 42, archivedAt)).resolves.toMatchObject({ archivedAt: archivedAt.toISOString() });
    expect(mocks.trainingProgram.update).not.toHaveBeenCalled();
  });

  it("refuses to write over a version that is newer than the edited one", async () => {
    mocks.trainingProgram.findFirst.mockResolvedValueOnce(programRow({ currentVersionId: 12, currentVersion: { versionNumber: 4, exercises: [] } }));
    await expect(repository.updateProgramWithNewVersion({ programId: 7, profileId: 42, name: "Mine", baseVersionId: 11 }))
      .rejects.toMatchObject({ code: "program_changed", currentVersionId: 12 });
    expect(mocks.trainingProgramVersion.create).not.toHaveBeenCalled();
  });
});
