import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import {
  DIARY_COMPLETENESS,
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  MATCH_METHOD,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
} from "@/modules/training/training.constants";
import {
  ExerciseHasSetsError,
  ResistanceChangeBlockedError,
  SessionNotEditableError,
  SessionNotFoundError,
  SetValidationError,
  WorkoutNotEligibleError,
} from "@/modules/training/training.errors";
import { TrainingRepository } from "@/modules/training/training.repository";
import { TrainingService } from "@/modules/training/training.service";
import * as relativeMuscleShadowService from "@/modules/model-episodes/experimental-cessation-detraining-shadow.service";
import * as unifiedPublicationService from "@/modules/model-episodes/unified-experimental-physiology-state.service";
import { currentPhysiologyV7Versions } from "@/modules/model-episodes/physiology-v7-persistence";

type MockDb = ReturnType<typeof buildDb>;

function decimal(value: number | null) {
  return value === null ? null : new Prisma.Decimal(value);
}

function buildDb() {
  const db = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([]),
    physiologyV7Lifecycle: {
      findUnique: vi.fn().mockResolvedValue({ profileId: 1 }),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    modelEpisode: { findMany: vi.fn().mockResolvedValue([]) },
    unifiedPublicationBlock: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    exerciseCatalog: { findMany: vi.fn(), findFirst: vi.fn() },
    trainingProgram: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    trainingProgramVersion: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
    strengthDiarySession: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    strengthDiaryProgramChange: { create: vi.fn() },
    strengthSessionExercise: {
      findFirst: vi.fn(),
      findUnique: vi.fn().mockResolvedValue({ sessionId: 50 }),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    strengthSet: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      aggregate: vi.fn().mockResolvedValue({ _max: { setNumber: 0 } }),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    trainingSetCreateOperation: {
      count: vi.fn().mockResolvedValue(0),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    trainingSourceChange: { create: vi.fn().mockResolvedValue({}) },
    workout: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    activeEnergyEventAlias: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    activeEnergyCanonicalEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
  db.strengthSessionExercise.update.mockResolvedValue({});
  db.strengthSessionExercise.create.mockResolvedValue({ id: 999 });
  db.strengthSessionExercise.delete.mockResolvedValue({});
  db.strengthDiaryProgramChange.create.mockResolvedValue({ id: 1 });
  db.strengthDiarySession.update.mockResolvedValue({ revision: 2, accountingInputRevision: 2 });
  db.strengthDiarySession.delete.mockResolvedValue({});
  db.strengthSet.updateMany.mockResolvedValue({ count: 0 });
  return db;
}

const catalogA = {
  id: 1,
  name: "Жим гантелей сидячи",
  stableKey: "seated_dumbbell_press",
  isActive: true,
  muscleMapping: null,
  resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
};
const catalogB = {
  id: 2,
  name: "Гіперекстензія",
  stableKey: "hyperextension",
  isActive: true,
  muscleMapping: null,
  resistanceType: RESISTANCE.RESISTANCE_BAND,
};
const catalogC = {
  id: 3,
  name: "Віджимання від ручок",
  stableKey: "pushup_handles",
  isActive: true,
  muscleMapping: null,
  resistanceType: RESISTANCE.BODYWEIGHT,
};

const workoutStartAt = new Date("2026-08-12T16:04:00Z");

function strengthWorkout(overrides: Record<string, unknown> = {}) {
  return {
    id: 77,
    type: "Traditional Strength Training",
    startAt: workoutStartAt,
    endAt: new Date("2026-08-12T17:17:00Z"),
    durationMinutes: 73,
    activeEnergyKcal: 410,
    externalId: "g-1",
    matchedDiarySession: null,
    ...overrides,
  };
}

function programRecord(programId: number, currentVersionId: number, archivedAt: Date | null = null) {
  return {
    id: programId,
    name: programId === 10 ? "Моє тренування" : "Інша програма",
    archivedAt,
    currentVersionId,
  };
}

function versionRecord(
  versionId: number,
  versionNumber: number,
  exercises: Array<{ catalogId: number; name: string; plannedSets: number; resistanceType: string }>,
) {
  return {
    id: versionId,
    versionNumber,
    exercises: exercises.map((exercise, index) => ({
      exerciseCatalogId: exercise.catalogId,
      sortOrder: index,
      plannedSets: exercise.plannedSets,
      resistanceType: exercise.resistanceType,
      exerciseCatalog: {
        id: exercise.catalogId,
        name: exercise.name,
        stableKey: exercise.catalogId === 1
          ? "seated_dumbbell_press"
          : exercise.catalogId === 2
            ? "hyperextension"
            : "pushup_handles",
        muscleMapping: null,
      },
    })),
  };
}

/** Detail row shape returned by sessionDetailSelect. */
function retrospectiveDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 50,
    profileId: 1,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.RETROSPECTIVE,
    revision: 1,
    accountingInputRevision: 1,
    programId: 10,
    programVersionId: 101,
    webStartedAt: null as Date | null,
    webEndedAt: null as Date | null,
    matchStatus: MATCH_STATUS.MATCHED,
    matchMethod: MATCH_METHOD.DIRECT_BACKFILL as string | null,
    matchedAt: new Date("2026-09-17T12:00:00Z"),
    matchedWorkoutId: 77 as number | null,
    createdAt: new Date("2026-09-17T12:00:00Z"),
    updatedAt: new Date("2026-09-17T12:00:00Z"),
    program: { id: 10, name: "Моє тренування" },
    programVersion: { id: 101, versionNumber: 1 },
    matchedWorkout: {
      id: 77,
      type: "Traditional Strength Training",
      startAt: workoutStartAt,
      endAt: new Date("2026-08-12T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 410,
      externalId: "g-1",
    },
    exercises: [
      {
        id: 501,
        sourceExerciseCatalogId: 1,
        stableKey: null,
        snapshotExerciseName: catalogA.name,
        sortOrder: 0,
        plannedSets: 3,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        origin: EXERCISE_ORIGIN.PLANNED,
        muscleMappingSnapshot: null,
        sets: [],
      },
      {
        id: 502,
        sourceExerciseCatalogId: 2,
        stableKey: null,
        snapshotExerciseName: catalogB.name,
        sortOrder: 1,
        plannedSets: 3,
        resistanceType: RESISTANCE.RESISTANCE_BAND,
        origin: EXERCISE_ORIGIN.PLANNED,
        muscleMappingSnapshot: null,
        sets: [],
      },
    ],
    ...overrides,
  };
}

/** Row shape returned by findSessionForEdit. */
function sessionForEdit(overrides: Record<string, unknown> = {}) {
  return {
    id: 50,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.RETROSPECTIVE,
    revision: 1,
    accountingInputRevision: 1,
    programId: 10,
    programVersionId: 101,
    webStartedAt: null as Date | null,
    matchedWorkout: { id: 77, startAt: workoutStartAt },
    exercises: [
      {
        id: 501,
        sourceExerciseCatalogId: 1,
        stableKey: null,
        snapshotExerciseName: catalogA.name,
        sortOrder: 0,
        plannedSets: 3,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        origin: EXERCISE_ORIGIN.PLANNED,
        _count: { sets: 2 },
      },
      {
        id: 502,
        sourceExerciseCatalogId: 2,
        stableKey: null,
        snapshotExerciseName: catalogB.name,
        sortOrder: 1,
        plannedSets: 3,
        resistanceType: RESISTANCE.RESISTANCE_BAND,
        origin: EXERCISE_ORIGIN.PLANNED,
        _count: { sets: 1 },
      },
    ],
    ...overrides,
  };
}

function makeService(db: MockDb) {
  return new TrainingService(db as never, new TrainingRepository(db as never));
}

describe("retrospective diary creation from historical workouts", () => {
  let db: MockDb;
  let service: TrainingService;
  let repository: TrainingRepository;

  beforeEach(() => {
    db = buildDb();
    repository = new TrainingRepository(db as never);
    vi.spyOn(repository, "materializeAccounting").mockResolvedValue(1);
    service = new TrainingService(db as never, repository);
  });

  function arrangeProgram(archivedAt: Date | null = null) {
    db.trainingProgram.findFirst.mockResolvedValue(programRecord(10, 101, archivedAt));
    db.trainingProgramVersion.findFirst.mockResolvedValue(versionRecord(101, 1, [
      { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
      { catalogId: 2, name: catalogB.name, plannedSets: 3, resistanceType: RESISTANCE.RESISTANCE_BAND },
    ]));
  }

  it("creates a COMPLETED RETROSPECTIVE session directly linked to the workout", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout());
    arrangeProgram();
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());

    const session = await service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1);

    expect(repository.materializeAccounting).toHaveBeenCalledWith({ sessionId: 50, profileId: 1, mode: "ordinary" });

    expect(db.strengthDiarySession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: SESSION_STATUS.COMPLETED,
        entryMode: ENTRY_MODE.RETROSPECTIVE,
        webStartedAt: null,
        webEndedAt: null,
        matchStatus: MATCH_STATUS.MATCHED,
        matchMethod: MATCH_METHOD.DIRECT_BACKFILL,
        matchedWorkoutId: 77,
        exercises: expect.objectContaining({
          create: expect.arrayContaining([
            expect.objectContaining({
              snapshotExerciseName: catalogA.name,
              muscleMappingSnapshot: expect.objectContaining({
                availability: "available",
                stableKey: "seated_dumbbell_press",
                provenance: "approved-v7-registry",
              }),
            }),
            expect.objectContaining({
              snapshotExerciseName: catalogB.name,
              muscleMappingSnapshot: expect.objectContaining({
                availability: "available",
                stableKey: "hyperextension",
              }),
            }),
          ]),
        }),
      }),
    }));
    expect(session.entryMode).toBe(ENTRY_MODE.RETROSPECTIVE);
    expect(session.status).toBe(SESSION_STATUS.COMPLETED);
    expect(session.webStartedAt).toBeNull();
    expect(session.matchMethod).toBe(MATCH_METHOD.DIRECT_BACKFILL);
    expect(session.matchedWorkout?.startAt).toBe(workoutStartAt.toISOString());
    expect(session.exercises.map((exercise) => exercise.origin)).toEqual([
      EXERCISE_ORIGIN.PLANNED,
      EXERCISE_ORIGIN.PLANNED,
    ]);
  });

  it("does not run physiology publication inline when creating a retrospective session", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout());
    arrangeProgram();
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findUnique.mockResolvedValueOnce({
      id: 50,
      profileId: 1,
      status: SESSION_STATUS.COMPLETED,
      effectiveAccountingAt: workoutStartAt,
      webStartedAt: null,
      createdAt: workoutStartAt,
      matchedWorkoutId: 77,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.DIRECT_BACKFILL,
      matchedAt: workoutStartAt,
      matchedWorkout: { id: 77, sourceIdentity: "garmin:g-1", startAt: workoutStartAt, endAt: new Date("2026-08-12T17:17:00Z") },
    });
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());
    db.$queryRaw.mockResolvedValue([{ requestedGeneration: 1 }]);
    const relativeMuscleRefresh = vi.spyOn(
      relativeMuscleShadowService,
      "rebuildAuthoritativeRelativeMuscleTrajectory",
    );
    const unifiedRebuild = vi.spyOn(
      unifiedPublicationService,
      "rebuildUnifiedExperimentalPhysiologyStateV1",
    ).mockResolvedValueOnce({} as never);
    const repository = new TrainingRepository(db as never);
    vi.spyOn(repository, "materializeAccounting").mockResolvedValue(1);
    const refreshDependencies = vi.fn(async () => {
      await relativeMuscleShadowService.rebuildAuthoritativeRelativeMuscleTrajectory({ profileId: 1, fromDate: "2026-08-12" });
      await unifiedPublicationService.rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1 });
    });
    service = new TrainingService(
      db as never,
      repository,
      refreshDependencies,
    );

    await expect(service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1)).resolves.toMatchObject({
      id: 50,
      entryMode: ENTRY_MODE.RETROSPECTIVE,
    });

    expect(refreshDependencies).not.toHaveBeenCalled();
    expect(relativeMuscleRefresh).not.toHaveBeenCalled();
    expect(unifiedRebuild).not.toHaveBeenCalled();
    expect(db.unifiedPublicationBlock.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_source_sourceKey: { profileId: 1, source: "training", sourceKey: "50" } },
    }));
    relativeMuscleRefresh.mockRestore();
    unifiedRebuild.mockRestore();
  });

  it("snapshots program exercises as PLANNED without running the fuzzy matcher", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout());
    arrangeProgram();
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());

    await service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1);

    expect(db.strengthDiarySession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        exercises: {
          create: [
            expect.objectContaining({
              snapshotExerciseName: catalogA.name,
              origin: EXERCISE_ORIGIN.PLANNED,
            }),
            expect.objectContaining({
              snapshotExerciseName: catalogB.name,
              origin: EXERCISE_ORIGIN.PLANNED,
            }),
          ],
        },
      }),
    }));
    // Candidate search is the fuzzy matcher's only data source.
    expect(db.workout.findMany).not.toHaveBeenCalled();
  });

  it("allows an archived program for historical backfill", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout());
    arrangeProgram(new Date("2026-09-01T00:00:00Z"));
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());

    await expect(service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1))
      .resolves.toMatchObject({ id: 50 });
  });

  it("rejects a stepper workout without writing a session", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout({
      type: "Stair Climbing",
      externalId: "stair-1",
    }));

    await expect(service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1))
      .rejects.toBeInstanceOf(WorkoutNotEligibleError);
    expect(db.strengthDiarySession.create).not.toHaveBeenCalled();
  });

  it("returns the existing session instead of creating a duplicate", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout({
      matchedDiarySession: {
        id: 50,
        status: SESSION_STATUS.COMPLETED,
        entryMode: ENTRY_MODE.RETROSPECTIVE,
        program: { id: 10, name: "Моє тренування" },
        exercises: [],
      },
    }));
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());

    const session = await service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1);

    expect(session.id).toBe(50);
    expect(db.strengthDiarySession.create).not.toHaveBeenCalled();
  });

  it("reports created versus existing sessions in a bulk backfill", async () => {
    db.workout.findFirst
      .mockResolvedValueOnce(strengthWorkout({ id: 77 }))
      .mockResolvedValueOnce(strengthWorkout({
        id: 78,
        matchedDiarySession: {
          id: 51,
          status: SESSION_STATUS.COMPLETED,
          entryMode: ENTRY_MODE.RETROSPECTIVE,
          program: { id: 10, name: "Моє тренування" },
          exercises: [],
        },
      }))
      .mockResolvedValueOnce(strengthWorkout({ id: 79, type: "Stair Climbing" }));
    arrangeProgram();
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findFirst.mockImplementation((args: { where?: { id?: number } }) => Promise.resolve(
      args.where?.id === 51
        ? retrospectiveDetail({ id: 51, matchedWorkoutId: 78 })
        : retrospectiveDetail(),
    ));

    const result = await service.bulkCreateSessionsFromWorkouts({
      workoutIds: [77, 78, 79],
      programId: 10,
    }, 1);

    expect(result.createdSessionIds).toEqual([50]);
    expect(result.existingSessionIds).toEqual([51]);
    expect(result.rejected).toEqual([{ workoutId: 79, error: "workout_not_eligible" }]);
    expect(db.strengthDiarySession.create).toHaveBeenCalledTimes(1);
  });

  it("coexists with an ACTIVE live session (no single-session guard)", async () => {
    db.workout.findFirst.mockResolvedValue(strengthWorkout());
    arrangeProgram();
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());

    await expect(service.createSessionFromWorkout({ workoutId: 77, programId: 10 }, 1))
      .resolves.toMatchObject({ entryMode: ENTRY_MODE.RETROSPECTIVE });

    const activeLookups = db.strengthDiarySession.findFirst.mock.calls.filter(
      ([args]) => (args as { where?: { status?: string } }).where?.status === SESSION_STATUS.ACTIVE,
    );
    expect(activeLookups).toHaveLength(0);
  });
});

describe("historical strength workout listing", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    service = makeService(db);
  });

  it("classifies backfill progress and excludes non-strength types", async () => {
    db.workout.findMany.mockResolvedValue([
      { ...strengthWorkout({ id: 77 }), matchedDiarySession: null },
      {
        ...strengthWorkout({ id: 78 }),
        matchedDiarySession: {
          id: 50,
          program: { name: "Моє тренування" },
          exercises: [{ _count: { sets: 0 } }, { _count: { sets: 0 } }],
        },
      },
      {
        ...strengthWorkout({ id: 79 }),
        matchedDiarySession: {
          id: 51,
          program: { name: "Моє тренування" },
          exercises: [{ _count: { sets: 3 } }, { _count: { sets: 0 } }],
        },
      },
      {
        ...strengthWorkout({ id: 80 }),
        matchedDiarySession: {
          id: 52,
          program: { name: "Моє тренування" },
          exercises: [{ _count: { sets: 3 } }],
        },
      },
      { ...strengthWorkout({ id: 81, type: "Stair Climbing" }), matchedDiarySession: null },
    ]);

    const rows = await service.listHistoricalStrengthWorkouts({ profileId: 1, limit: 10 });

    expect(rows.map((row) => row.workoutId)).toEqual([77, 78, 79, 80]);
    expect(rows.map((row) => row.diaryCompleteness)).toEqual([
      DIARY_COMPLETENESS.NO_DIARY,
      DIARY_COMPLETENESS.DIARY_EMPTY,
      DIARY_COMPLETENESS.DIARY_PARTIAL,
      DIARY_COMPLETENESS.DIARY_WITH_SETS,
    ]);
    expect(db.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        type: { equals: "Traditional Strength Training", mode: "insensitive" },
      }),
    }));
  });
});

describe("historical program reassignment", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    // Prisma transaction clients intentionally omit `$transaction`; production
    // code uses that distinction to avoid opening a nested transaction.
    db.$transaction.mockImplementation(async (callback) => {
      const transaction = Object.fromEntries(
        Object.entries(db).filter(([key]) => key !== "$transaction"),
      );
      return callback(transaction as MockDb);
    });
    db.physiologyV7Lifecycle.upsert.mockResolvedValue({
      profileId: 1,
      ...currentPhysiologyV7Versions,
    });
    db.$queryRaw.mockResolvedValue([{
      profileId: 1,
      staleFromDate: "2026-08-12",
      invalidationGeneration: 2,
      currentThroughDate: null,
      productionStaleFromDate: "2026-08-12",
      productionPublishedGeneration: null,
      unifiedPublishedGeneration: null,
    }]);
    service = makeService(db);
  });

  function arrangeChangeTo(exercises: Array<{
    catalogId: number;
    name: string;
    plannedSets: number;
    resistanceType: string;
  }>) {
    // The repository re-reads the source session inside its locked write
    // transaction before recording old/new provenance. The preflight and
    // transactional reads are profile-scoped findFirst calls.
    db.strengthDiarySession.findFirst
      .mockResolvedValue(retrospectiveDetail())
      .mockResolvedValueOnce(sessionForEdit())
      .mockResolvedValueOnce(retrospectiveDetail({
        programId: 10,
        programVersionId: 101,
        matchedWorkout: { ...retrospectiveDetail().matchedWorkout, sourceIdentity: "garmin:g-1" },
      }));
    db.trainingProgram.findFirst.mockResolvedValue(programRecord(20, 201));
    db.trainingProgramVersion.findFirst.mockResolvedValue(versionRecord(201, 1, exercises));
    db.strengthSessionExercise.findMany.mockImplementation(async (args: { where?: { id?: { in?: number[] } } }) => {
      const rows = [{ id: 501, sets: [{ id: 900 }] }, { id: 502, sets: [{ id: 901 }] }];
      const ids = args.where?.id?.in;
      return ids ? rows.filter(({ id }) => ids.includes(id)) : rows;
    });
    db.exerciseCatalog.findMany.mockImplementation(async (args: { where?: { id?: { in?: number[] } } }) =>
      (args.where?.id?.in ?? []).map((id) => ({ id })));
  }

  it("preserves recorded sets for exercises matching on catalog + resistance type", async () => {
    arrangeChangeTo([
      { catalogId: 1, name: catalogA.name, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
      { catalogId: 3, name: catalogC.name, plannedSets: 3, resistanceType: RESISTANCE.BODYWEIGHT },
    ]);

    await service.changeSessionProgram(50, { programId: 20 }, 1);

    expect(db.strengthSessionExercise.delete).not.toHaveBeenCalled();
    expect(db.strengthSessionExercise.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: { sortOrder: 0, plannedSets: 4, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, origin: EXERCISE_ORIGIN.PLANNED },
    });
    expect(db.strengthDiaryProgramChange.create).toHaveBeenCalledWith({
      data: {
        sessionId: 50,
        fromProgramId: 10,
        fromProgramVersionId: 101,
        toProgramId: 20,
        toProgramVersionId: 201,
      },
    });
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId_id: { profileId: 1, id: 50 } },
      data: expect.objectContaining({
        programId: 20,
        programVersionId: 201,
        revision: { increment: 1 },
      }),
    }));
  });

  it("keeps an orphan exercise as EXTRA instead of deleting its sets", async () => {
    arrangeChangeTo([
      { catalogId: 1, name: catalogA.name, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
      { catalogId: 3, name: catalogC.name, plannedSets: 3, resistanceType: RESISTANCE.BODYWEIGHT },
    ]);

    await service.changeSessionProgram(50, { programId: 20 }, 1);

    expect(db.strengthSessionExercise.delete).not.toHaveBeenCalled();
    expect(db.strengthSessionExercise.update).toHaveBeenCalledWith({
      where: { id: 502 },
      data: { sortOrder: 2, plannedSets: 3, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, origin: EXERCISE_ORIGIN.EXTRA },
    });
    expect(db.strengthSessionExercise.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sourceExerciseCatalogId: 3,
        sortOrder: 1,
        origin: EXERCISE_ORIGIN.PLANNED,
      }),
    }));
  });

  it("never silently converts loads when the resistance type differs", async () => {
    arrangeChangeTo([
      { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.RESISTANCE_BAND },
    ]);

    await service.changeSessionProgram(50, { programId: 20 }, 1);

    expect(db.strengthSessionExercise.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sourceExerciseCatalogId: 1,
        resistanceType: RESISTANCE.RESISTANCE_BAND,
        origin: EXERCISE_ORIGIN.PLANNED,
        sortOrder: 0,
      }),
    }));
    expect(db.strengthSessionExercise.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: { sortOrder: 1, plannedSets: 3, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null, origin: EXERCISE_ORIGIN.EXTRA },
    });
    expect(db.strengthSet.updateMany).not.toHaveBeenCalled();
    expect(db.strengthSet.delete).not.toHaveBeenCalled();
  });
});

describe("session-level exercise edits", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());
    service = makeService(db);
  });

  it("adds a manual EXTRA exercise without touching the program template", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(sessionForEdit())
      .mockResolvedValueOnce(retrospectiveDetail());
    db.exerciseCatalog.findMany.mockResolvedValue([catalogC]);
    db.exerciseCatalog.findFirst.mockResolvedValue(catalogC);
    db.strengthSessionExercise.findMany.mockResolvedValue([{ id: 501 }, { id: 502 }]);
    db.strengthSessionExercise.create.mockResolvedValue({ id: 503 });

    await service.addSessionExercise(50, {
      catalogId: 3,
      plannedSets: 3,
      resistanceType: RESISTANCE.BODYWEIGHT,
    }, 1);

    expect(db.strengthSessionExercise.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sessionId: 50,
        sourceExerciseCatalogId: 3,
        snapshotExerciseName: catalogC.name,
        sortOrder: 2,
        plannedSets: 3,
        resistanceType: RESISTANCE.BODYWEIGHT,
        origin: EXERCISE_ORIGIN.EXTRA,
      }),
    }));
    expect(db.trainingProgramVersion.create).not.toHaveBeenCalled();
    expect(db.trainingProgram.update).not.toHaveBeenCalled();
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ revision: { increment: 1 } }),
    }));
  });

  it("refuses to remove an exercise with recorded sets unless confirmed", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionForEdit());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      sortOrder: 0,
      plannedSets: 3,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      sets: [
        { id: 900, weightKg: decimal(30), bandNominalResistanceKg: null },
        { id: 901, weightKg: decimal(32.5), bandNominalResistanceKg: null },
      ],
    });

    await expect(service.deleteSessionExercise(50, 501, {}, 1))
      .rejects.toBeInstanceOf(ExerciseHasSetsError);
    expect(db.strengthSessionExercise.delete).not.toHaveBeenCalled();
  });

  it("rechecks an exercise's set rows under the repository lock before deletion", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionForEdit());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501, sessionId: 50, sortOrder: 0, plannedSets: 3,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT, origin: EXERCISE_ORIGIN.PLANNED, sets: [],
    });
    db.strengthSet.count.mockResolvedValue(1);

    await expect(service.deleteSessionExercise(50, 501, { confirm: true }, 1))
      .rejects.toBeInstanceOf(ExerciseHasSetsError);

    expect(db.strengthSessionExercise.delete).not.toHaveBeenCalled();
    expect(db.trainingSetCreateOperation.updateMany).not.toHaveBeenCalled();
  });

  it("keeps recorded sets when deletion is confirmed", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(sessionForEdit())
      .mockResolvedValueOnce(retrospectiveDetail());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      sortOrder: 0,
      plannedSets: 3,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      sets: [{ id: 900, weightKg: decimal(30), bandNominalResistanceKg: null }],
    });
    db.strengthSessionExercise.findMany.mockResolvedValue([{ id: 501 }, { id: 502 }]);

    await expect(service.deleteSessionExercise(50, 501, { confirm: true }, 1))
      .rejects.toBeInstanceOf(ExerciseHasSetsError);

    expect(db.strengthSessionExercise.delete).not.toHaveBeenCalled();
    expect(db.trainingSetCreateOperation.updateMany).not.toHaveBeenCalled();
  });

  it("blocks a resistance-type change that would strand recorded loads", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionForEdit());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      sortOrder: 0,
      plannedSets: 3,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      sets: [{ id: 900, weightKg: decimal(30), bandNominalResistanceKg: null }],
    });

    await expect(
      service.updateSessionExercise(50, 501, { resistanceType: RESISTANCE.RESISTANCE_BAND }, 1),
    ).rejects.toBeInstanceOf(ResistanceChangeBlockedError);
    expect(db.strengthSet.updateMany).not.toHaveBeenCalled();
  });

  it("accepts the legacy confirmation flag without changing category or deleting recorded loads", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(sessionForEdit())
      .mockResolvedValueOnce(retrospectiveDetail());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      sortOrder: 0,
      plannedSets: 3,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      origin: EXERCISE_ORIGIN.PLANNED,
      sets: [{ id: 900, weightKg: decimal(30), bandNominalResistanceKg: null }],
    });
    db.strengthSet.findMany.mockResolvedValue([{ id: 900 }]);

    await service.updateSessionExercise(50, 501, {
      resistanceType: RESISTANCE.RESISTANCE_BAND,
      confirmResistanceChange: true,
    }, 1);

    expect(db.strengthSet.updateMany).not.toHaveBeenCalled();
    expect(db.strengthSessionExercise.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ resistanceType: RESISTANCE.RESISTANCE_BAND }),
    }));
  });

  it("reorders session exercises and bumps the diary revision", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(sessionForEdit())
      .mockResolvedValueOnce(retrospectiveDetail());
    db.strengthSessionExercise.findMany.mockResolvedValue([{ id: 501 }, { id: 502 }]);

    await service.reorderSessionExercises(50, { exerciseIds: [502, 501] }, 1);

    expect(db.strengthSessionExercise.update).toHaveBeenCalledWith({
      where: { id: 502 },
      data: { sortOrder: 0 },
    });
    expect(db.strengthSessionExercise.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: { sortOrder: 1 },
    });
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { revision: { increment: 1 } },
    }));
  });
});

describe("set edits on a completed retrospective session", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());
    service = makeService(db);
  });

  const completedSession = {
    id: 50,
    status: SESSION_STATUS.COMPLETED,
    entryMode: ENTRY_MODE.RETROSPECTIVE,
    matchedWorkout: { startAt: workoutStartAt },
  };

  it("bumps the accounting input revision when a completed set is edited", async () => {
    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      reps: 10,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      sessionExercise: {
        id: 501,
        sessionId: 50,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: completedSession,
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 8,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: new Date("2026-09-17T12:30:00Z"),
    });

    const updated = await service.updateSet(50, 900, { reps: 8 }, 1);

    expect(updated.reps).toBe(8);
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: {
        revision: { increment: 1 },
        accountingInputRevision: { increment: 1 },
        currentSnapshotRevision: null,
      },
      select: { accountingInputRevision: true },
    });
  });

  it("allows a cancelled session's recorded set to be corrected", async () => {
    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      reps: 10,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      sessionExercise: {
        id: 501,
        sessionId: 50,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { ...completedSession, status: SESSION_STATUS.CANCELLED },
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 8,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: new Date("2026-09-17T12:30:00Z"),
    });

    await expect(service.updateSet(50, 900, { reps: 8 }, 1)).resolves.toMatchObject({ reps: 8 });
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: {
        revision: { increment: 1 },
        accountingInputRevision: { increment: 1 },
        currentSnapshotRevision: null,
      },
      select: { accountingInputRevision: true },
    });
  });

  it("bumps both revisions while logging a live ACTIVE session", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail({
      status: SESSION_STATUS.ACTIVE,
      entryMode: ENTRY_MODE.LIVE,
      matchedWorkoutId: null,
      matchedWorkout: null,
      webStartedAt: workoutStartAt,
    }));
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      session: {
        id: 50,
        status: SESSION_STATUS.ACTIVE,
        entryMode: ENTRY_MODE.LIVE,
        matchedWorkout: null,
      },
      sets: [],
    });
    db.strengthSet.create.mockResolvedValue({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 12,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: workoutStartAt,
    });

    await service.createSet(50, 501, { reps: 12, weightKg: 30 }, 1);
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        revision: { increment: 1 },
        accountingInputRevision: { increment: 1 },
        currentSnapshotRevision: null,
      }),
    }));
  });

  it("keeps bodyweight semantics: no load columns allowed", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 503,
      sessionId: 50,
      resistanceType: RESISTANCE.BODYWEIGHT,
      session: completedSession,
      sets: [],
    });

    await expect(service.createSet(50, 503, { reps: 12, weightKg: 30 }, 1))
      .rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.create).not.toHaveBeenCalled();
  });

  it("keeps band semantics: bandNominalResistanceKg instead of weightKg", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 502,
      sessionId: 50,
      resistanceType: RESISTANCE.RESISTANCE_BAND,
      session: completedSession,
      sets: [],
    });

    await expect(service.createSet(50, 502, { reps: 15, weightKg: 20 }, 1))
      .rejects.toBeInstanceOf(SetValidationError);

    db.strengthSet.create.mockResolvedValue({
      id: 901,
      sessionExerciseId: 502,
      setNumber: 1,
      reps: 15,
      weightKg: null,
      bandNominalResistanceKg: decimal(108),
      rir: null,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: workoutStartAt,
    });

    const created = await service.createSet(50, 502, { reps: 15, bandNominalResistanceKg: 108 }, 1);
    expect(created.weightKg).toBeNull();
    expect(created.bandNominalResistanceKg).toBe(108);
  });

  it("persists optional RIR on retrospective create and clears it on edit", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      session: completedSession,
      sets: [],
    });
    db.strengthSet.create.mockResolvedValue({
      id: 902,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 10,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: 2,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: workoutStartAt,
    });

    const created = await service.createSet(50, 501, { reps: 10, weightKg: 30, rir: 2 }, 1);
    expect(created.rir).toBe(2);
    expect(db.strengthSet.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rir: 2 }),
    }));

    db.strengthSet.findFirst.mockResolvedValue({
      id: 902,
      reps: 10,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: 2,
      completedAt: workoutStartAt,
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: completedSession,
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 902,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 10,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: workoutStartAt,
      createdAt: workoutStartAt,
      updatedAt: new Date("2026-09-17T12:40:00Z"),
    });

    const cleared = await service.updateSet(50, 902, { rir: null }, 1);
    expect(cleared.rir).toBeNull();
  });
});

describe("matcher isolation for retrospective sessions", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    service = makeService(db);
  });

  it("returns no match candidates when there is no live web interval", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());
    await expect(service.listMatchCandidates(50, 1)).resolves.toEqual([]);
    expect(db.workout.findMany).not.toHaveBeenCalled();
  });

  it("skips DIRECT_BACKFILL sessions during delayed-sync auto matching", async () => {
    db.strengthDiarySession.findMany.mockResolvedValue([{
      id: 50,
      entryMode: ENTRY_MODE.RETROSPECTIVE,
      webStartedAt: null,
      webEndedAt: null,
      matchMethod: MATCH_METHOD.DIRECT_BACKFILL,
      matchedWorkoutId: 77,
    }]);

    await service.afterHealthSyncMatch("2026-08-12", { profileId: 1, timezone: "UTC" });

    expect(db.workout.findMany).not.toHaveBeenCalled();
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
  });

  it("excludes retrospective rows from the pending-overlap query", async () => {
    db.strengthDiarySession.findMany.mockResolvedValue([]);
    await service.afterHealthSyncMatch("2026-08-12", { profileId: 1, timezone: "UTC" });

    expect(db.strengthDiarySession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        entryMode: { not: ENTRY_MODE.RETROSPECTIVE },
        webStartedAt: expect.objectContaining({ not: null }),
      }),
    }));
  });
});

describe("delete diary session without touching Garmin", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    service = makeService(db);
  });

  it("hard-deletes the diary and returns the matched workout id untouched", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail());
    db.strengthDiarySession.delete.mockResolvedValue({ id: 50 });
    db.$transaction.mockImplementation(async (callback: (tx: MockDb) => unknown) => {
      const tx = { ...db };
      Reflect.deleteProperty(tx, "$transaction");
      return callback(tx as MockDb);
    });
    db.physiologyV7Lifecycle.upsert.mockResolvedValue({
      profileId: 1,
      staleFromDate: null,
      invalidationGeneration: 0,
      currentThroughDate: null,
      productionStaleFromDate: null,
      productionPublishedGeneration: null,
      unifiedPublishedGeneration: null,
      ...currentPhysiologyV7Versions,
    });
    db.physiologyV7Lifecycle.updateMany.mockResolvedValue({ count: 1 });
    db.$queryRaw.mockResolvedValue([{
      profileId: 1,
      staleFromDate: "2026-09-17",
      invalidationGeneration: 1,
      currentThroughDate: null,
      productionStaleFromDate: "2026-09-17",
      productionPublishedGeneration: null,
      unifiedPublishedGeneration: null,
    }]);

    const result = await service.deleteDiarySession(50, 1);

    expect(result).toEqual({ matchedWorkoutId: 77 });
    expect(db.strengthDiarySession.delete).toHaveBeenCalledWith({ where: { profileId_id: { profileId: 1, id: 50 } } });
    expect(db.workout.findFirst).not.toHaveBeenCalled();
    expect(db.workout.findMany).not.toHaveBeenCalled();
  });

  it("rechecks an empty active live diary under the repository lock before cleanup deletion", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce({ id: 50, matchedWorkoutId: null })
      .mockResolvedValueOnce({
        profileId: 1,
        status: SESSION_STATUS.ACTIVE,
        entryMode: ENTRY_MODE.LIVE,
        effectiveAccountingAt: null,
        accountingTimeZone: null,
        webStartedAt: workoutStartAt,
        createdAt: workoutStartAt,
        matchedWorkoutId: null,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedAt: null,
        matchedWorkout: null,
      });
    db.strengthSet.count.mockResolvedValue(1);
    db.$transaction.mockImplementation(async (callback: (tx: MockDb) => unknown) => {
      const tx = { ...db };
      Reflect.deleteProperty(tx, "$transaction");
      return callback(tx as MockDb);
    });

    const result = await new TrainingRepository(db as never).deleteDiarySession(50, 1, { onlyIfEmptyActiveLive: true });

    expect(result).toEqual({ deleted: false, matchedWorkoutId: null });
    expect(db.strengthDiarySession.delete).not.toHaveBeenCalled();
    expect(db.trainingSetCreateOperation.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to delete an ACTIVE live session", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(retrospectiveDetail({
      status: SESSION_STATUS.ACTIVE,
      entryMode: ENTRY_MODE.LIVE,
      webStartedAt: workoutStartAt,
    }));

    await expect(service.deleteDiarySession(50, 1)).rejects.toBeInstanceOf(SessionNotEditableError);
    expect(db.strengthDiarySession.delete).not.toHaveBeenCalled();
  });

  it("maps missing session to not found", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(null);
    await expect(service.deleteDiarySession(999, 1)).rejects.toBeInstanceOf(SessionNotFoundError);
  });
});
