/**
 * Program read/write group for training repository persistence.
 *
 * Owns the program CRUD and version-history queries. TrainingRepository keeps
 * facade methods with the same signatures, so service and test callers are unchanged.
 */

import { Prisma, type PrismaClient } from "@prisma/client";
import { requireProfileId } from "@/modules/profile/profile-scope";
import type { ProgramExerciseDto, ProgramVersionSummaryDto, TrainingProgramDto, TrainingProgramSummaryDto } from "./training.types";
import type { ResistanceType } from "./training.constants";
import { ProgramChangedError } from "./training.errors";

export const programExerciseSelect = {
  id: true,
  exerciseCatalogId: true,
  sortOrder: true,
  plannedSets: true,
  plannedRepsMin: true,
  plannedRepsMax: true,
  plannedRir: true,
  resistanceType: true,
  loadAccountingConfigSnapshot: true,
  exerciseCatalog: { select: { id: true, name: true } },
} satisfies Prisma.ProgramExerciseSelect;

type ProgramExerciseRecord = Prisma.ProgramExerciseGetPayload<{ select: typeof programExerciseSelect }>;

export function toProgramExerciseDto(record: ProgramExerciseRecord): ProgramExerciseDto {
  return {
    id: record.id,
    catalogId: record.exerciseCatalogId,
    catalogName: record.exerciseCatalog.name,
    order: record.sortOrder,
    plannedSets: record.plannedSets,
    plannedRepsMin: record.plannedRepsMin,
    plannedRepsMax: record.plannedRepsMax,
    plannedRir: record.plannedRir,
    resistanceType: record.resistanceType as ResistanceType,
    loadAccountingConfigSnapshot: record.loadAccountingConfigSnapshot ?? null,
  };
}

export function nullableJsonInput(value: Prisma.InputJsonValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : value;
}

export type OrderedProgramExerciseWrite = {
  exerciseCatalogId: number;
  sortOrder: number;
  plannedSets: number;
  plannedRepsMin: number | null;
  plannedRepsMax: number | null;
  plannedRir: number | null;
  resistanceType: ResistanceType;
  loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
};

export class TrainingProgramRepository {
  constructor(private readonly db: PrismaClient) {}

  async listPrograms(options: {
    profileId: number;
    includeArchived?: boolean;
  }): Promise<TrainingProgramSummaryDto[]> {
    const profileId = requireProfileId(options.profileId);
    const rows = await this.db.trainingProgram.findMany({
      where: {
        profileId,
        ...(options.includeArchived ? {} : { archivedAt: null }),
      },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        currentVersionId: true,
        createdAt: true,
        updatedAt: true,
        currentVersion: {
          select: {
            id: true,
            versionNumber: true,
            _count: { select: { exercises: true } },
          },
        },
      },
      orderBy: [{ archivedAt: "asc" }, { name: "asc" }, { id: "asc" }],
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      currentVersionId: row.currentVersionId,
      currentVersionNumber: row.currentVersion?.versionNumber ?? null,
      exerciseCount: row.currentVersion?._count.exercises ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async getProgram(
    programId: number,
    profileId: number,
  ): Promise<TrainingProgramDto | null> {
    profileId = requireProfileId(profileId);
    const row = await this.db.trainingProgram.findFirst({
      where: { id: programId, profileId },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        currentVersionId: true,
        createdAt: true,
        updatedAt: true,
        currentVersion: {
          select: {
            id: true,
            versionNumber: true,
            exercises: {
              select: programExerciseSelect,
              orderBy: { sortOrder: "asc" },
            },
          },
        },
      },
    });
    if (!row) return null;

    return {
      id: row.id,
      name: row.name,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      currentVersionId: row.currentVersionId,
      currentVersionNumber: row.currentVersion?.versionNumber ?? null,
      exercises: (row.currentVersion?.exercises ?? []).map(toProgramExerciseDto),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async createProgramWithVersion(input: {
    profileId: number;
    name: string;
    exercises: OrderedProgramExerciseWrite[];
  }): Promise<TrainingProgramDto> {
    const profileId = requireProfileId(input.profileId);

    const created = await this.db.$transaction(async (tx) => {
      const program = await tx.trainingProgram.create({
        data: { profileId, name: input.name },
        select: { id: true },
      });
      const version = await tx.trainingProgramVersion.create({
        data: {
          profileId,
          programId: program.id,
          versionNumber: 1,
          exercises: {
            create: input.exercises.map((exercise) => ({
              sortOrder: exercise.sortOrder,
              plannedSets: exercise.plannedSets,
              plannedRepsMin: exercise.plannedRepsMin,
              plannedRepsMax: exercise.plannedRepsMax,
              plannedRir: exercise.plannedRir,
              resistanceType: exercise.resistanceType,
              loadAccountingConfigSnapshot: nullableJsonInput(exercise.loadAccountingConfigSnapshot),
              exerciseCatalog: {
                connect: { profileId_id: { profileId, id: exercise.exerciseCatalogId } },
              },
              profile: { connect: { id: profileId } },
            })),
          },
        },
        select: { id: true },
      });
      await tx.trainingProgram.update({
        where: { profileId_id: { profileId, id: program.id } },
        data: { currentVersionId: version.id },
      });
      return program.id;
    });

    const dto = await this.getProgram(created, profileId);
    if (!dto) throw new Error("created program missing after write");
    return dto;
  }

  async updateProgramWithNewVersion(input: {
    programId: number;
    profileId: number;
    name?: string;
    exercises?: OrderedProgramExerciseWrite[];
    baseVersionId?: number;
  }): Promise<TrainingProgramDto | null> {
    const profileId = requireProfileId(input.profileId);

    const updatedId = await this.db.$transaction(async (tx) => {
      const existing = await tx.trainingProgram.findFirst({
        where: { id: input.programId, profileId },
        select: {
          id: true,
          name: true,
          currentVersionId: true,
          currentVersion: {
            select: {
              versionNumber: true,
              exercises: {
                select: {
                  exerciseCatalogId: true,
                  sortOrder: true,
                  plannedSets: true,
                  plannedRepsMin: true,
                  plannedRepsMax: true,
                  plannedRir: true,
                  resistanceType: true,
                  loadAccountingConfigSnapshot: true,
                },
                orderBy: { sortOrder: "asc" },
              },
            },
          },
        },
      });
      if (!existing) return null;
      if (input.baseVersionId !== undefined && existing.currentVersionId !== null && existing.currentVersionId !== input.baseVersionId) {
        throw new ProgramChangedError(existing.currentVersionId);
      }

      const nextName = input.name ?? existing.name;
      const nextExercises =
        input.exercises
        ?? (existing.currentVersion?.exercises ?? []).map((exercise) => ({
          exerciseCatalogId: exercise.exerciseCatalogId,
          sortOrder: exercise.sortOrder,
          plannedSets: exercise.plannedSets,
          plannedRepsMin: exercise.plannedRepsMin,
          plannedRepsMax: exercise.plannedRepsMax,
          plannedRir: exercise.plannedRir,
          resistanceType: exercise.resistanceType as ResistanceType,
          loadAccountingConfigSnapshot: exercise.loadAccountingConfigSnapshot as Prisma.InputJsonValue | null,
        }));

      const nextVersionNumber = (existing.currentVersion?.versionNumber ?? 0) + 1;
      const version = await tx.trainingProgramVersion.create({
        data: {
          profileId,
          programId: existing.id,
          versionNumber: nextVersionNumber,
          exercises: {
            create: nextExercises.map((exercise) => ({
              sortOrder: exercise.sortOrder,
              plannedSets: exercise.plannedSets,
              plannedRepsMin: exercise.plannedRepsMin,
              plannedRepsMax: exercise.plannedRepsMax,
              plannedRir: exercise.plannedRir,
              resistanceType: exercise.resistanceType,
              loadAccountingConfigSnapshot: nullableJsonInput(exercise.loadAccountingConfigSnapshot),
              exerciseCatalog: {
                connect: { profileId_id: { profileId, id: exercise.exerciseCatalogId } },
              },
              profile: { connect: { id: profileId } },
            })),
          },
        },
        select: { id: true },
      });

      await tx.trainingProgram.update({
        where: { profileId_id: { profileId, id: existing.id } },
        data: {
          name: nextName,
          currentVersionId: version.id,
        },
      });

      return existing.id;
    });

    if (updatedId == null) return null;
    return this.getProgram(updatedId, profileId);
  }

  async archiveProgram(
    programId: number,
    profileId: number,
    archivedAt: Date = new Date(),
  ): Promise<TrainingProgramDto | null> {
    profileId = requireProfileId(profileId);
    const existing = await this.db.trainingProgram.findFirst({
      where: { id: programId, profileId },
      select: { id: true, archivedAt: true },
    });
    if (!existing) return null;
    if (existing.archivedAt) return this.getProgram(programId, profileId);

    await this.db.trainingProgram.update({
      where: { profileId_id: { profileId, id: programId } },
      data: { archivedAt },
    });
    return this.getProgram(programId, profileId);
  }

  /** Null when the program does not exist for this profile. */
  async listProgramVersions(
    programId: number,
    profileId: number,
  ): Promise<ProgramVersionSummaryDto[] | null> {
    profileId = requireProfileId(profileId);
    const program = await this.db.trainingProgram.findFirst({
      where: { id: programId, profileId },
      select: { id: true },
    });
    if (!program) return null;

    const rows = await this.db.trainingProgramVersion.findMany({
      where: { programId, profileId },
      select: {
        id: true,
        programId: true,
        versionNumber: true,
        createdAt: true,
        _count: { select: { exercises: true } },
      },
      orderBy: [{ versionNumber: "desc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      programId: row.programId,
      versionNumber: row.versionNumber,
      exerciseCount: row._count.exercises,
      createdAt: row.createdAt.toISOString(),
    }));
  }

}
