import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  MATCH_METHOD,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
} from "@/modules/training/training.constants";
import {
  ActiveSessionExistsError,
  SetCreateOperationUnresolvedError,
  SetValidationError,
  StaleStrengthEnergySourceError,
  WorkoutAlreadyMatchedError,
} from "@/modules/training/training.errors";
import { TrainingRepository } from "@/modules/training/training.repository";
import { TrainingService } from "@/modules/training/training.service";
import { ManualMatchSchema } from "@/modules/training/training.schema";
import { currentPhysiologyV7Versions } from "@/modules/model-episodes/physiology-v7-persistence";
import {
  buildCanonicalStrengthTrainingInputV7,
  canonicalStrengthTrainingInputV7Fingerprint,
} from "@/modules/model-episodes/strength-training-input-v7";
import * as relativeMuscleShadowService from "@/modules/model-episodes/experimental-cessation-detraining-shadow.service";
import * as unifiedPublicationService from "@/modules/model-episodes/unified-experimental-physiology-state.service";

type MockDb = {
  exerciseCatalog: {
    findMany: ReturnType<typeof vi.fn>;
  };
  trainingProgram: {
    findMany: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  trainingProgramVersion: {
    create: ReturnType<typeof vi.fn>;
  };
  strengthDiarySession: {
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  strengthSessionExercise: {
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
  };
  strengthSet: {
    findFirst: ReturnType<typeof vi.fn>;
    aggregate: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
  workout: {
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
  };
  modelEpisode: { findMany: ReturnType<typeof vi.fn> };
  activeEnergyCanonicalEvent: { updateMany: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn> };
  activeEnergyEventAlias: { findMany: ReturnType<typeof vi.fn> };
  physiologyV7Lifecycle: { upsert: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  physiologyV7DailyResult: { findFirst: ReturnType<typeof vi.fn> };
  trainingSetCreateOperation: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
  $executeRaw: ReturnType<typeof vi.fn>;
  $transaction: ReturnType<typeof vi.fn>;
  $queryRaw: ReturnType<typeof vi.fn>;
};

function decimal(value: number | null) {
  return value === null ? null : new Prisma.Decimal(value);
}

function buildDb(): MockDb {
  const db: MockDb = {
    exerciseCatalog: { findMany: vi.fn() },
    trainingProgram: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    trainingProgramVersion: { create: vi.fn() },
    strengthDiarySession: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({ accountingInputRevision: 2 }),
      delete: vi.fn(),
    },
    strengthSessionExercise: { findFirst: vi.fn(), findUnique: vi.fn().mockResolvedValue({ sessionId: 50 }) },
    strengthSet: {
      findFirst: vi.fn(),
      aggregate: vi.fn().mockResolvedValue({ _max: { setNumber: null } }),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
    },
    workout: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    modelEpisode: { findMany: vi.fn().mockResolvedValue([]) },
    activeEnergyCanonicalEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    activeEnergyEventAlias: { findMany: vi.fn().mockResolvedValue([]) },
    physiologyV7Lifecycle: {
      upsert: vi.fn().mockResolvedValue({
        profileId: 1,
        staleFromDate: null,
        currentThroughDate: null,
        invalidationGeneration: 0,
        ...currentPhysiologyV7Versions,
      }),
      update: vi.fn().mockResolvedValue({}),
    },
    physiologyV7DailyResult: { findFirst: vi.fn().mockResolvedValue(null) },
    trainingSetCreateOperation: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      count: vi.fn().mockResolvedValue(0),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn(),
    $queryRaw: vi.fn().mockResolvedValue([{
      profileId: 1,
      staleFromDate: "2026-09-17",
      invalidationGeneration: 1,
      currentThroughDate: null,
      productionStaleFromDate: "2026-09-17",
      productionPublishedGeneration: null,
      unifiedPublishedGeneration: null,
    }]),
  };
  const transactionClient = { ...db } as Partial<MockDb>;
  delete transactionClient.$transaction;
  db.$transaction.mockImplementation(async (callback: (tx: MockDb) => unknown) =>
    callback(transactionClient as MockDb));
  db.strengthDiarySession.findUnique = vi.fn().mockResolvedValue({
    effectiveAccountingAt: null,
    webStartedAt: new Date("2026-09-17T16:00:00Z"),
    createdAt: new Date("2026-09-17T15:00:00Z"),
  });
  return db;
}

const catalogA = {
  id: 1,
  name: "Жим гантелей сидячи",
  stableKey: "seated_dumbbell_press",
  isActive: true,
  muscleMapping: null,
};
const catalogB = {
  id: 2,
  name: "Гіперекстензія",
  stableKey: "hyperextension",
  isActive: true,
  muscleMapping: null,
};
const catalogC = {
  id: 3,
  name: "Віджимання від ручок",
  stableKey: "pushup_handles",
  isActive: true,
  muscleMapping: null,
};

function programRecord(versionNumber: number, exercises: Array<{
  catalogId: number;
  name: string;
  plannedSets: number;
  resistanceType: string;
  sortOrder: number;
}>) {
  return {
    id: 10,
    name: "Моє тренування",
    archivedAt: null,
    currentVersionId: 100 + versionNumber,
    createdAt: new Date("2026-09-01T10:00:00Z"),
    updatedAt: new Date("2026-09-01T10:00:00Z"),
    currentVersion: {
      id: 100 + versionNumber,
      versionNumber,
      exercises: exercises.map((exercise, index) => ({
        id: 1000 + index,
        exerciseCatalogId: exercise.catalogId,
        sortOrder: exercise.sortOrder,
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
        },
      })),
      _count: { exercises: exercises.length },
    },
  };
}

function sessionDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 50,
    profileId: 1,
    status: SESSION_STATUS.ACTIVE,
    entryMode: ENTRY_MODE.LIVE,
    revision: 1,
    programId: 10,
    programVersionId: 101,
    webStartedAt: new Date("2026-09-17T16:02:00Z") as Date | null,
    webEndedAt: null as Date | null,
    matchStatus: MATCH_STATUS.PENDING,
    matchMethod: null as string | null,
    matchedAt: null as Date | null,
    matchedWorkoutId: null as number | null,
    createdAt: new Date("2026-09-17T16:02:00Z"),
    updatedAt: new Date("2026-09-17T16:02:00Z"),
    program: { id: 10, name: "Моє тренування" },
    programVersion: { id: 101, versionNumber: 1 },
    matchedWorkout: null,
    exercises: [
      {
        id: 501,
        sourceExerciseCatalogId: 1,
        stableKey: null,
        snapshotExerciseName: "Жим гантелей сидячи",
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
        snapshotExerciseName: "Гіперекстензія",
        sortOrder: 1,
        plannedSets: 3,
        resistanceType: RESISTANCE.RESISTANCE_BAND,
        origin: EXERCISE_ORIGIN.PLANNED,
        muscleMappingSnapshot: null,
        sets: [],
      },
      {
        id: 503,
        sourceExerciseCatalogId: 3,
        stableKey: null,
        snapshotExerciseName: "Віджимання від ручок",
        sortOrder: 2,
        plannedSets: 3,
        resistanceType: RESISTANCE.BODYWEIGHT,
        origin: EXERCISE_ORIGIN.PLANNED,
        muscleMappingSnapshot: null,
        sets: [],
      },
    ],
    ...overrides,
  };
}

function withRecordedSet(session: ReturnType<typeof sessionDetail>) {
  return {
    ...session,
    exercises: session.exercises.map((exercise, index) => index === 0 ? {
      ...exercise,
      sets: [{
        id: 901,
        sessionExerciseId: exercise.id,
        setNumber: 1,
        reps: 8,
        weightKg: decimal(40),
        bandNominalResistanceKg: null,
        rir: null,
        comment: null,
        completedAt: new Date("2026-09-17T16:10:00Z"),
        createdAt: new Date("2026-09-17T16:11:00Z"),
        updatedAt: new Date("2026-09-17T16:11:00Z"),
      }],
    } : exercise),
  };
}

function requireFinishedSession<T>(session: T | null): T {
  if (session === null) throw new Error("a recorded workout must return its completed session");
  return session;
}

describe("canonical Strength active-energy reads", () => {
  it("uses the persisted canonical source and revision in Training session history", async () => {
    const db = buildDb();
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      currentSnapshotRevision: null,
      accountingOperations: [],
    }));
    db.activeEnergyEventAlias.findMany.mockResolvedValue([{
      sourceType: "strength-session",
      event: {
        currentKcal: 273,
        currentSource: "bodycast-strength-met-fallback",
        resolutionRevision: 7,
        isStale: false,
      },
    }]);

    const session = await new TrainingRepository(db as never).getSession(50, 1);

    expect(db.activeEnergyEventAlias.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        profileId: 1,
        OR: expect.arrayContaining([{ sourceType: "strength-session", sourceId: "50" }]),
      }),
    }));
    expect(session?.selectedActiveEnergy).toEqual({
      status: "current",
      kcal: 273,
      source: "bodycast-strength-met-fallback",
      fullCoverage: true,
      resolutionRevision: 7,
    });
  });
});

describe("TrainingService programs", () => {
  it("keeps existing manual-match payloads and accepts the explicit resume action", () => {
    expect(ManualMatchSchema.safeParse({ workoutId: null }).success).toBe(true);
    expect(ManualMatchSchema.safeParse({ workoutId: 77 }).success).toBe(true);
    expect(ManualMatchSchema.safeParse({ action: "resume-pending" }).success).toBe(true);
    expect(ManualMatchSchema.safeParse({ action: "resume-pending", workoutId: null }).success).toBe(false);
  });

  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    const repo = new TrainingRepository(db as never);
    vi.spyOn(repo, "materializeAccounting").mockResolvedValue(1);
    service = new TrainingService(db as never, repo);
  });

  it("reads an exact set for ambiguous-mutation reconciliation without finalizing sessions", async () => {
    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 2,
      reps: 8,
      weightKg: decimal(32.5),
      bandNominalResistanceKg: null,
      rir: 2,
      comment: "fixture",
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:09:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
      loadAccountingOverride: { additionalLoadKg: 2 },
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 50, status: SESSION_STATUS.COMPLETED },
      },
    });

    await expect(service.getSetForSession(50, 900, 1)).resolves.toEqual({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 2,
      reps: 8,
      weightKg: 32.5,
      bandNominalResistanceKg: null,
      rir: 2,
      comment: "fixture",
      completedAt: "2026-09-17T16:10:00.000Z",
      createdAt: "2026-09-17T16:09:00.000Z",
      updatedAt: "2026-09-17T16:12:00.000Z",
      loadAccountingOverride: { additionalLoadKg: 2 },
    });
    expect(db.strengthSet.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 900, sessionExercise: { sessionId: 50, session: { profileId: 1 } } },
    }));
    expect(db.strengthDiarySession.findMany).not.toHaveBeenCalled();
  });

  it("does not await physiology publication after manual Training matching", async () => {
    const previousEvent = new Date("2071-01-01T12:00:00.000Z");
    const currentEvent = new Date("2071-01-02T16:00:00.000Z");
    const oldSession = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      matchStatus: MATCH_STATUS.AMBIGUOUS,
      matchedWorkoutId: null,
      matchedWorkout: null,
      webStartedAt: previousEvent,
    });
    const refreshedSession = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: 77,
      matchedWorkout: {
        id: 77,
        type: "Traditional Strength Training",
        startAt: currentEvent,
        endAt: new Date("2071-01-02T17:00:00.000Z"),
        durationMinutes: 60,
        activeEnergyKcal: 300,
        externalId: "fixture-workout",
      },
      webStartedAt: previousEvent,
    });
    const repository = {
      getSession: vi.fn().mockResolvedValueOnce(oldSession).mockResolvedValueOnce(refreshedSession).mockResolvedValue(refreshedSession),
      findWorkoutById: vi.fn().mockResolvedValue({
        id: 77,
        type: "Traditional Strength Training",
        startAt: currentEvent,
        endAt: new Date("2071-01-02T17:00:00.000Z"),
        matchedDiarySession: null,
      }),
      applyMatchResult: vi.fn().mockResolvedValue(undefined),
      materializeAccounting: vi.fn().mockResolvedValue(1),
    };
    const failShadows = vi.fn().mockRejectedValue(new Error("fixture dependent shadow failed"));
    const invalidate = vi.spyOn(unifiedPublicationService, "invalidateUnifiedRelativeMuscleSuffixV1").mockResolvedValue(null);
    const relativeRebuild = vi.spyOn(relativeMuscleShadowService, "rebuildAuthoritativeRelativeMuscleTrajectory").mockResolvedValue(undefined);
    const unifiedRebuild = vi.spyOn(unifiedPublicationService, "rebuildUnifiedExperimentalPhysiologyStateV1")
      .mockResolvedValue(undefined);
    const serviceWithFailedShadow = new TrainingService(prisma, repository as never, failShadows);

    try {
      const result = await serviceWithFailedShadow.manualMatch(50, { workoutId: 77 }, 1);
      expect(result.status).toBe(SESSION_STATUS.COMPLETED);
      expect(failShadows).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
      expect(relativeRebuild).not.toHaveBeenCalled();
      expect(unifiedRebuild).not.toHaveBeenCalled();
    } finally {
      invalidate.mockRestore();
      relativeRebuild.mockRestore();
      unifiedRebuild.mockRestore();
    }
  });

  it("resumes Garmin matching only from an explicit manual no-sync decision", async () => {
    const unmatched = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      entryMode: ENTRY_MODE.LIVE,
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: null,
      matchedWorkout: null,
    });
    const pending = sessionDetail({
      ...unmatched,
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedAt: null,
    });
    const repository = {
      getSession: vi.fn().mockResolvedValueOnce(unmatched).mockResolvedValueOnce(pending),
      applyMatchResult: vi.fn().mockResolvedValue(undefined),
      materializeAccounting: vi.fn().mockResolvedValue(1),
    };
    const resumableService = new TrainingService(prisma, repository as never);

    await expect(resumableService.manualMatch(50, { action: "resume-pending" }, 1)).resolves.toMatchObject({
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedWorkoutId: null,
    });
    expect(repository.applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedWorkoutId: null,
      matchedAt: null,
      expectedCurrentMatch: {
        matchStatus: MATCH_STATUS.UNMATCHED,
        matchMethod: MATCH_METHOD.MANUAL,
        matchedWorkoutId: null,
      },
    }));
    expect(repository.materializeAccounting).toHaveBeenCalledWith({ sessionId: 50, profileId: 1, mode: "ordinary" });
  });

  it("keeps a newly completed LIVE session pending before its timeout", async () => {
    const pending = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      entryMode: ENTRY_MODE.LIVE,
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedWorkoutId: null,
      matchedWorkout: null,
    });
    const unmatched = sessionDetail({
      ...pending,
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedAt: new Date("2026-09-17T17:20:00.000Z"),
    });
    const repository = {
      getSession: vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(unmatched),
      applyMatchResult: vi.fn().mockResolvedValue(undefined),
      materializeAccounting: vi.fn().mockResolvedValue(1),
    };
    const service = new TrainingService(prisma, repository as never);

    await expect(service.manualMatch(50, { workoutId: null }, 1)).resolves.toMatchObject({
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: null,
    });
    expect(repository.applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 1,
      sessionId: 50,
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: null,
      matchedAt: expect.any(Date),
    }));
    expect(repository.materializeAccounting).toHaveBeenCalledWith({ sessionId: 50, profileId: 1, mode: "ordinary" });
  });

  it("finalizes only expired pending Garmin waits and keeps the write race-fenced", async () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    const repository = {
      listExpiredPendingMatchSessionIds: vi.fn().mockResolvedValue([50]),
      applyMatchResult: vi.fn().mockResolvedValue(undefined),
      materializeAccounting: vi.fn().mockResolvedValue(1),
    };
    const service = new TrainingService(prisma, repository as never);

    await expect(service.expirePendingMatchWaits(1, now)).resolves.toBe(1);
    const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
    expect(repository.listExpiredPendingMatchSessionIds).toHaveBeenCalledWith(1, cutoff);
    expect(repository.applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 1,
      sessionId: 50,
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: null,
      matchedAt: now,
      expectedCurrentMatch: {
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedWorkoutId: null,
      },
      pendingMatchExpiryBefore: cutoff,
    }));
    expect(repository.materializeAccounting).toHaveBeenCalledWith({ sessionId: 50, profileId: 1, mode: "ordinary" });
  });

  it("rejects resume when the no-sync decision has already changed", async () => {
    const matched = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: 77,
    });
    const repository = {
      getSession: vi.fn().mockResolvedValue(matched),
      applyMatchResult: vi.fn(),
    };
    const resumableService = new TrainingService(prisma, repository as never);

    await expect(resumableService.manualMatch(50, { action: "resume-pending" }, 1))
      .rejects.toMatchObject({ code: "session_not_editable" });
    expect(repository.applyMatchResult).not.toHaveBeenCalled();
  });

  it("fences a stale resume under the profile transaction before changing the match", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue({
      id: 50,
      profileId: 1,
      status: SESSION_STATUS.COMPLETED,
      effectiveAccountingAt: new Date("2026-09-17T16:02:00Z"),
      accountingTimeZone: "UTC",
      accountingTimeZoneProvenance: "profile",
      webStartedAt: new Date("2026-09-17T16:02:00Z"),
      createdAt: new Date("2026-09-17T15:00:00Z"),
      matchedWorkoutId: 77,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedAt: new Date("2026-09-17T17:20:00Z"),
    });
    const repository = new TrainingRepository(db as never);

    await expect(repository.applyMatchResult({
      profileId: 1,
      sessionId: 50,
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedWorkoutId: null,
      matchedAt: null,
      expectedCurrentMatch: {
        matchStatus: MATCH_STATUS.UNMATCHED,
        matchMethod: MATCH_METHOD.MANUAL,
        matchedWorkoutId: null,
      },
    })).rejects.toMatchObject({ code: "training_concurrent_mutation" });
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
    expect(db.workout.findUnique).not.toHaveBeenCalled();
  });

  it("does not rebuild Unified after a completed-session dependency refresh fails", async () => {
    const session = sessionDetail({ status: SESSION_STATUS.COMPLETED });
    const repository = { getSession: vi.fn().mockResolvedValue(session) };
    const refreshError = new Error("private database diagnostic and user data");
    Object.assign(refreshError, { code: "P2034" });
    refreshError.stack = [
      "Error: private database diagnostic and user data",
      "    at refresh (/app/src/modules/training/dependency-refresh.ts:42:8)",
    ].join("\n");
    const failedShadowRefresh = vi.fn().mockRejectedValue(refreshError);
    const productionService = new TrainingService(prisma as never, repository as never, failedShadowRefresh);
    const internals = productionService as unknown as {
      refreshUnifiedAfterCompletedSessionMutation: (sessionId: number, profileId: number, operation: string) => Promise<void>;
    };
    const unifiedRebuild = vi.spyOn(unifiedPublicationService, "rebuildUnifiedExperimentalPhysiologyStateV1");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let loggedFailureText = "";

    try {
      await internals.refreshUnifiedAfterCompletedSessionMutation(50, 1, "test-session-edit");
      loggedFailureText = String(warning.mock.calls[0]?.[0]);
    } finally {
      warning.mockRestore();
    }

    expect(repository.getSession).toHaveBeenCalledWith(50, 1);
    expect(failedShadowRefresh).toHaveBeenCalledWith({ session, profileId: 1 });
    expect(unifiedRebuild).not.toHaveBeenCalled();
    const loggedFailure = JSON.parse(loggedFailureText) as Record<string, unknown>;
    expect(loggedFailure).toMatchObject({
      event: "training_unified_republication_failed",
      operation: "test-session-edit-dependency-refresh",
      stage: "session-dependent-shadow-chain",
      errorCode: "P2034",
      errorFrame: "src/modules/training/dependency-refresh.ts:42:8",
    });
    expect(JSON.stringify(loggedFailure)).not.toContain("private database diagnostic");
    expect(JSON.stringify(loggedFailure)).not.toContain("user data");
    unifiedRebuild.mockRestore();
  });

  it("returns after a completed-session accounting refresh without awaiting physiology", async () => {
    const before = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      materializationState: "current",
      activeEnergyMassReference: { snapshotRevision: 1 },
    });
    const after = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      materializationState: "current",
      activeEnergyMassReference: { snapshotRevision: 2 },
    });
    const repository = {
      getSession: vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(after),
      materializeAccounting: vi.fn().mockResolvedValue(2),
    };
    const refreshDependencies = vi.fn().mockResolvedValue(undefined);
    const productionService = new TrainingService(prisma, repository as never, refreshDependencies);

    await expect(productionService.refreshSessionAccounting(50, 1, "completed-accounting-refresh"))
      .resolves.toMatchObject({ status: SESSION_STATUS.COMPLETED, snapshotRevision: 2 });

    expect(repository.materializeAccounting).toHaveBeenCalledWith({
      sessionId: 50, profileId: 1, mode: "refresh", idempotencyKey: "completed-accounting-refresh",
    });
    expect(refreshDependencies).not.toHaveBeenCalled();
  });

  it("derives program resistance categories from catalog identities", async () => {
    db.exerciseCatalog.findMany.mockResolvedValue([catalogA, catalogB, catalogC]);
    db.trainingProgram.create.mockResolvedValue({ id: 10 });
    db.trainingProgramVersion.create.mockResolvedValue({ id: 101 });
    db.trainingProgram.update.mockResolvedValue({});
    db.trainingProgram.findFirst.mockResolvedValue(programRecord(1, [
      { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 0 },
      { catalogId: 2, name: catalogB.name, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 1 },
      { catalogId: 3, name: catalogC.name, plannedSets: 3, resistanceType: RESISTANCE.BODYWEIGHT, sortOrder: 2 },
    ]));

    const program = await service.createProgram({
      name: "Моє тренування",
      exercises: [
        { catalogId: 1, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
        { catalogId: 2, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
        { catalogId: 3, plannedSets: 3, resistanceType: RESISTANCE.BODYWEIGHT },
      ],
    }, 1);

    expect(program.currentVersionNumber).toBe(1);
    expect(program.exercises.map((e) => e.order)).toEqual([0, 1, 2]);
    expect(program.exercises.map((e) => e.resistanceType)).toEqual([
      RESISTANCE.EXTERNAL_WEIGHT,
      RESISTANCE.EXTERNAL_WEIGHT,
      RESISTANCE.BODYWEIGHT,
    ]);
    expect(db.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ versionNumber: 1 }),
    }));
    expect(db.trainingProgramVersion.create.mock.calls[0]?.[0].data.exercises.create.map((exercise: { resistanceType: string }) => exercise.resistanceType)).toEqual([
      RESISTANCE.EXTERNAL_WEIGHT,
      RESISTANCE.EXTERNAL_WEIGHT,
      RESISTANCE.BODYWEIGHT,
    ]);
  });

  it("uses catalog resistance when a reordered program sends a stale legacy category", async () => {
    const bodyweightCatalog = { ...catalogC };
    const dto = { id: 10, name: "Reordered", currentVersionNumber: 1, exercises: [] };
    const repository = {
      getProgram: vi.fn().mockResolvedValue(dto),
      findCatalogByIds: vi.fn().mockResolvedValue([bodyweightCatalog]),
      updateProgramWithNewVersion: vi.fn().mockResolvedValue(dto),
    };
    const serviceWithCatalogOwnedResistance = new TrainingService(prisma, repository as never);

    await expect(serviceWithCatalogOwnedResistance.updateProgram(10, {
      exercises: [
      // Older clients can send this field; the catalog is authoritative.
        { catalogId: bodyweightCatalog.id, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, order: 0 },
      ],
    }, 1)).resolves.toEqual(dto);
    expect(repository.updateProgramWithNewVersion).toHaveBeenCalledWith(expect.objectContaining({
      programId: 10,
      exercises: [expect.objectContaining({ resistanceType: RESISTANCE.BODYWEIGHT })],
    }));
  });

  it("rejects a conflicting category when creating a program", async () => {
    db.exerciseCatalog.findMany.mockResolvedValue([catalogA]);
    await expect(service.createProgram({
      name: "Tampered category",
      exercises: [{ catalogId: 1, plannedSets: 3, resistanceType: RESISTANCE.BODYWEIGHT }],
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.trainingProgram.create).not.toHaveBeenCalled();
  });

  it("edits by creating a new version and never mutates old version exercises", async () => {
    db.trainingProgram.findFirst
      .mockResolvedValueOnce(programRecord(1, [
        { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 0 },
        { catalogId: 2, name: catalogB.name, plannedSets: 3, resistanceType: RESISTANCE.RESISTANCE_BAND, sortOrder: 1 },
      ]))
      .mockResolvedValueOnce({
        id: 10,
        name: "Моє тренування",
        currentVersionId: 101,
        currentVersion: {
          versionNumber: 1,
          exercises: [
            {
              exerciseCatalogId: 1,
              sortOrder: 0,
              plannedSets: 3,
              resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
            },
            {
              exerciseCatalogId: 2,
              sortOrder: 1,
              plannedSets: 3,
              resistanceType: RESISTANCE.RESISTANCE_BAND,
            },
          ],
        },
      })
      .mockResolvedValueOnce(programRecord(2, [
        { catalogId: 2, name: catalogB.name, plannedSets: 2, resistanceType: RESISTANCE.RESISTANCE_BAND, sortOrder: 0 },
        { catalogId: 1, name: catalogA.name, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 1 },
      ]));
    db.exerciseCatalog.findMany.mockResolvedValue([catalogA, catalogB]);
    db.trainingProgramVersion.create.mockResolvedValue({ id: 102 });
    db.trainingProgram.update.mockResolvedValue({});

    const updated = await service.updateProgram(10, {
      exercises: [
        { catalogId: 2, plannedSets: 2, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, order: 0 },
        { catalogId: 1, plannedSets: 4, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, order: 1 },
      ],
    }, 1);

    expect(updated.currentVersionNumber).toBe(2);
    expect(updated.exercises.map((e) => ({ catalogId: e.catalogId, plannedSets: e.plannedSets, order: e.order }))).toEqual([
      { catalogId: 2, plannedSets: 2, order: 0 },
      { catalogId: 1, plannedSets: 4, order: 1 },
    ]);
    expect(db.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ versionNumber: 2 }),
    }));
  });

  it("archives a program without hard delete", async () => {
    db.trainingProgram.findFirst
      .mockResolvedValueOnce({ id: 10, archivedAt: null })
      .mockResolvedValueOnce({
        ...programRecord(1, [
          { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 0 },
        ]),
        archivedAt: new Date("2026-09-17T12:00:00Z"),
      });
    db.trainingProgram.update.mockResolvedValue({});

    const archived = await service.archiveProgram(10, 1);
    expect(archived.archivedAt).toBe("2026-09-17T12:00:00.000Z");
    expect(db.trainingProgram.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ archivedAt: expect.any(Date) }),
    }));
  });
});

describe("TrainingService snapshot immutability", () => {
  it("reads pending energy without finalizing inactive sessions or writing raw inputs", async () => {
    const db = buildDb();
    const repo = new TrainingRepository(db as never);
    const service = new TrainingService(db as never, repo);
    const finalize = vi.spyOn(service as unknown as { finalizeInactiveSessions: () => Promise<void> }, "finalizeInactiveSessions");
    const read = vi.spyOn(repo, "getSession").mockResolvedValue(null);
    await service.getSession(50, 1, { readOnly: true });
    expect(read).toHaveBeenCalledWith(50, 1);
    expect(finalize).not.toHaveBeenCalled();
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
    expect(db.strengthSet.update).not.toHaveBeenCalled();
  });

  it("keeps session snapshot after program version bump", async () => {
    const db = buildDb();
    const service = new TrainingService(db as never, new TrainingRepository(db as never));

    const snapshotted = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      programVersionId: 101,
      programVersion: { id: 101, versionNumber: 1 },
      exercises: [
        {
          id: 501,
          sourceExerciseCatalogId: 1,
          stableKey: null,
          snapshotExerciseName: "Жим гантелей сидячи",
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
          snapshotExerciseName: "Гіперекстензія",
          sortOrder: 1,
          plannedSets: 3,
          resistanceType: RESISTANCE.RESISTANCE_BAND,
          origin: EXERCISE_ORIGIN.PLANNED,
          muscleMappingSnapshot: null,
          sets: [],
        },
      ],
    });

    db.strengthDiarySession.findFirst.mockResolvedValue(snapshotted);
    const session = await service.getSession(50, 1);
    expect(session?.programVersionNumber).toBe(1);
    expect(session?.exercises.map((e) => e.plannedSets)).toEqual([3, 3]);
    expect(session?.exercises.map((e) => e.snapshotExerciseName)).toEqual([
      "Жим гантелей сидячи",
      "Гіперекстензія",
    ]);
  });

  it("keeps historical V7 input identity when the current program version advances", async () => {
    const db = buildDb();
    const historical = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      programVersionId: 101,
      programVersion: { id: 101, versionNumber: 1 },
      program: { id: 10, name: "Upper v1" },
      exercises: sessionDetail().exercises.map((exercise, index) => index === 0
        ? {
            ...exercise,
            sets: [{
              id: 901,
              sessionExerciseId: exercise.id,
              setNumber: 1,
              reps: 8,
              weightKg: decimal(34),
              bandNominalResistanceKg: null,
              rir: 2,
              restBeforeSeconds: null,
              comment: null,
              completedAt: new Date("2026-09-17T16:30:00Z"),
              createdAt: new Date("2026-09-17T16:30:00Z"),
              updatedAt: new Date("2026-09-17T16:30:00Z"),
              loadAccountingOverride: null,
            }],
          }
        : exercise),
    });
    let currentProgramName = "Upper v1";
    db.strengthDiarySession.findFirst.mockImplementation(async () => ({
      ...historical,
      program: { id: 10, name: currentProgramName },
    }));
    const exercises = [
      { catalogId: 1, name: catalogA.name, plannedSets: 3, resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sortOrder: 0 },
      { catalogId: 2, name: catalogB.name, plannedSets: 3, resistanceType: RESISTANCE.RESISTANCE_BAND, sortOrder: 1 },
    ];
    db.trainingProgram.findFirst
      .mockResolvedValueOnce(programRecord(1, exercises))
      .mockResolvedValueOnce(programRecord(1, exercises))
      .mockResolvedValueOnce({ ...programRecord(2, exercises), name: "Renamed current program" });
    db.trainingProgramVersion.create.mockResolvedValue({ id: 102 });
    db.trainingProgram.update.mockImplementation(async (args: { data: { name: string } }) => {
      currentProgramName = args.data.name;
      return {};
    });

    const service = new TrainingService(db as never, new TrainingRepository(db as never));
    const before = await service.getSession(50, 1, { readOnly: true });
    expect(before).not.toBeNull();
    const beforeFingerprint = canonicalStrengthTrainingInputV7Fingerprint(
      buildCanonicalStrengthTrainingInputV7({ session: before!, heartRateSamples: [] }),
    );

    const renamed = await service.updateProgram(10, { name: "Renamed current program" }, 1);
    const after = await service.getSession(50, 1, { readOnly: true });
    expect(renamed.currentVersionNumber).toBe(2);
    expect(db.trainingProgramVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ versionNumber: 2 }),
    }));
    expect(db.trainingProgram.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: "Renamed current program", currentVersionId: 102 }),
    }));
    expect(after?.programVersionId).toBe(101);
    expect(after?.programVersionNumber).toBe(1);
    expect(after?.programName).toBe("Renamed current program");
    const afterFingerprint = canonicalStrengthTrainingInputV7Fingerprint(
      buildCanonicalStrengthTrainingInputV7({ session: after!, heartRateSamples: [] }),
    );
    expect(afterFingerprint).toBe(beforeFingerprint);
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
  });
});

describe("TrainingService live session", () => {
  let db: MockDb;
  let service: TrainingService;
  let repo: TrainingRepository;

  beforeEach(() => {
    db = buildDb();
    repo = new TrainingRepository(db as never);
    vi.spyOn(repo, "materializeAccounting").mockResolvedValue(1);
    service = new TrainingService(db as never, repo);
  });

  it("deletes an empty active live session on manual finish", async () => {
    const active = sessionDetail();
    const repository = {
      getSession: vi.fn().mockResolvedValue(active),
      deleteDiarySession: vi.fn().mockResolvedValue({ deleted: true, matchedWorkoutId: null }),
      materializeAccounting: vi.fn(),
    };
    const serviceWithEmptySession = new TrainingService(prisma, repository as never);

    await expect(serviceWithEmptySession.finishSession(50, 1)).resolves.toBeNull();
    expect(repository.deleteDiarySession).toHaveBeenCalledWith(50, 1, { onlyIfEmptyActiveLive: true });
    expect(repository.materializeAccounting).not.toHaveBeenCalled();
  });

  it("discards an empty live session on cancel without creating a cancelled history row", async () => {
    const active = sessionDetail();
    const repository = {
      getSession: vi.fn().mockResolvedValue(active),
      deleteDiarySession: vi.fn().mockResolvedValue({ deleted: true, matchedWorkoutId: null }),
      markSessionCancelled: vi.fn(),
    };
    const serviceWithEmptySession = new TrainingService(prisma, repository as never);

    await expect(serviceWithEmptySession.cancelSession(50, 1)).resolves.toBeNull();
    expect(repository.deleteDiarySession).toHaveBeenCalledWith(50, 1, { onlyIfEmptyActiveLive: true });
    expect(repository.markSessionCancelled).not.toHaveBeenCalled();
  });

  it("keeps an empty live session when cancel races an unresolved set create", async () => {
    const active = sessionDetail();
    const repository = {
      getSession: vi.fn().mockResolvedValue(active),
      deleteDiarySession: vi.fn().mockResolvedValue({ deleted: false, matchedWorkoutId: null }),
      markSessionCancelled: vi.fn(),
    };
    const serviceWithPendingCreate = new TrainingService(prisma, repository as never);

    await expect(serviceWithPendingCreate.cancelSession(50, 1)).rejects.toBeInstanceOf(SetCreateOperationUnresolvedError);
    expect(repository.getSession).toHaveBeenCalledTimes(2);
    expect(repository.markSessionCancelled).not.toHaveBeenCalled();
  });

  it("preserves a set that wins the race with cancel of an empty live session", async () => {
    const active = sessionDetail();
    const recorded = withRecordedSet(active);
    const cancelled = { ...recorded, status: SESSION_STATUS.CANCELLED };
    const repository = {
      getSession: vi.fn().mockResolvedValueOnce(active).mockResolvedValueOnce(recorded).mockResolvedValueOnce(cancelled),
      deleteDiarySession: vi.fn().mockResolvedValue({ deleted: false, matchedWorkoutId: null }),
      markSessionCancelled: vi.fn(),
    };
    const serviceWithRace = new TrainingService(prisma, repository as never);

    await expect(serviceWithRace.cancelSession(50, 1)).resolves.toEqual(cancelled);
    expect(repository.markSessionCancelled).toHaveBeenCalledWith(50, expect.any(Date), 1);
  });

  it("deletes only an empty active live session under the set-writer profile lock", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce({ id: 50, matchedWorkoutId: null })
      .mockResolvedValueOnce({
        profileId: 1,
        status: SESSION_STATUS.ACTIVE,
        entryMode: ENTRY_MODE.LIVE,
        effectiveAccountingAt: null,
        accountingTimeZone: null,
        webStartedAt: new Date("2026-09-17T16:02:00Z"),
        createdAt: new Date("2026-09-17T16:02:00Z"),
        matchedWorkoutId: null,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedAt: null,
        matchedWorkout: null,
      });

    const result = await repo.deleteDiarySession(50, 1, { onlyIfEmptyActiveLive: true });

    expect(result).toEqual({ deleted: true, matchedWorkoutId: null });
    expect(db.$executeRaw).toHaveBeenCalled();
    expect(db.strengthDiarySession.delete).toHaveBeenCalledTimes(1);
  });

  it("keeps an empty session when a set-create operation is still pending", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce({ id: 50, matchedWorkoutId: null })
      .mockResolvedValueOnce({
        profileId: 1,
        status: SESSION_STATUS.ACTIVE,
        entryMode: ENTRY_MODE.LIVE,
        effectiveAccountingAt: null,
        accountingTimeZone: null,
        webStartedAt: new Date("2026-09-17T16:02:00Z"),
        createdAt: new Date("2026-09-17T16:02:00Z"),
        matchedWorkoutId: null,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedAt: null,
        matchedWorkout: null,
      });
    db.trainingSetCreateOperation.count.mockResolvedValue(1);

    const result = await repo.deleteDiarySession(50, 1, { onlyIfEmptyActiveLive: true });

    expect(result).toEqual({ deleted: false, matchedWorkoutId: null });
    expect(db.strengthSet.count).not.toHaveBeenCalled();
    expect(db.strengthDiarySession.delete).not.toHaveBeenCalled();
  });

  it("keeps a set if it wins the race with empty-session expiry", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce({ id: 50, matchedWorkoutId: null })
      .mockResolvedValueOnce({
        profileId: 1,
        status: SESSION_STATUS.ACTIVE,
        entryMode: ENTRY_MODE.LIVE,
        effectiveAccountingAt: null,
        accountingTimeZone: null,
        webStartedAt: new Date("2026-09-17T16:02:00Z"),
        createdAt: new Date("2026-09-17T16:02:00Z"),
        matchedWorkoutId: null,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedAt: null,
        matchedWorkout: null,
      });
    db.strengthSet.count.mockResolvedValue(1);

    const result = await repo.deleteDiarySession(50, 1, { onlyIfEmptyActiveLive: true });

    expect(result).toEqual({ deleted: false, matchedWorkoutId: null });
    expect(db.strengthDiarySession.delete).not.toHaveBeenCalled();
  });

  it("enforces one ACTIVE session", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail());
    await expect(service.startSession(10, 1)).rejects.toBeInstanceOf(ActiveSessionExistsError);
  });

  it("starts a session by snapshotting current program exercises", async () => {
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(sessionDetail());
    db.trainingProgram.findFirst.mockResolvedValue({
      id: 10,
      name: "Моє тренування",
      archivedAt: null,
      currentVersionId: 101,
      currentVersion: {
        id: 101,
        versionNumber: 1,
        exercises: [
          {
            exerciseCatalogId: 1,
            sortOrder: 0,
            plannedSets: 3,
            resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
            exerciseCatalog: catalogA,
          },
          {
            exerciseCatalogId: 2,
            sortOrder: 1,
            plannedSets: 3,
            resistanceType: RESISTANCE.RESISTANCE_BAND,
            exerciseCatalog: catalogB,
          },
          {
            exerciseCatalogId: 3,
            sortOrder: 2,
            plannedSets: 3,
            resistanceType: RESISTANCE.BODYWEIGHT,
            exerciseCatalog: catalogC,
          },
        ],
      },
    });
    db.strengthDiarySession.create.mockResolvedValue({ id: 50 });

    const session = await service.startSession(10, 1);
    expect(session.status).toBe(SESSION_STATUS.ACTIVE);
    expect(session.exercises).toHaveLength(3);
    expect(db.strengthDiarySession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: SESSION_STATUS.ACTIVE,
        exercises: expect.objectContaining({
          create: expect.arrayContaining([
            expect.objectContaining({
              snapshotExerciseName: catalogA.name,
              plannedSets: 3,
              resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
              muscleMappingSnapshot: expect.objectContaining({
                availability: "available",
                stableKey: "seated_dumbbell_press",
                provenance: "approved-v7-registry",
              }),
            }),
          ]),
        }),
      }),
    }));
  });

  it("starts and resumes a programless LIVE session with no fabricated template", async () => {
    db.strengthDiarySession.findMany.mockResolvedValue([]);
    db.strengthDiarySession.findFirst.mockResolvedValue(null);
    const dynamicSession = {
      id: 51,
      status: SESSION_STATUS.ACTIVE,
      entryMode: ENTRY_MODE.LIVE,
      programId: null,
      programName: null,
      programVersionId: null,
      programVersionNumber: null,
      webStartedAt: "2026-10-15T09:00:00.000Z",
      webEndedAt: null,
      exercises: [],
    } as never;
    const createSnapshot = vi.spyOn(repo, "createSessionSnapshot").mockResolvedValue(dynamicSession);

    const created = await service.startDynamicSession(1, "Europe/Bratislava");

    expect(created).toBe(dynamicSession);
    expect(createSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 1,
      programId: null,
      programVersionId: null,
      entryMode: ENTRY_MODE.LIVE,
      accountingTimeZone: "Europe/Bratislava",
      accountingTimeZoneProvenance: "client-session",
      exercises: [],
    }));
    expect(db.trainingProgram.findFirst).not.toHaveBeenCalled();
  });

  it("supports set CRUD on active session exercises", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      session: { id: 50, status: SESSION_STATUS.ACTIVE },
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
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:10:00Z"),
      updatedAt: new Date("2026-09-17T16:10:00Z"),
    });

    const created = await service.createSet(50, 501, { reps: 12, weightKg: 30 }, 1);
    expect(created.weightKg).toBe(30);
    expect(created.bandNominalResistanceKg).toBeNull();

    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      reps: 12,
      weightKg: decimal(30),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 900,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 10,
      weightKg: decimal(32.5),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:10:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
    });

    const updated = await service.updateSet(50, 900, { reps: 10, weightKg: 32.5 }, 1);
    expect(updated.reps).toBe(10);
    expect(updated.weightKg).toBe(32.5);

    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      reps: 10,
      weightKg: decimal(32.5),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    db.strengthSet.delete.mockResolvedValue({});
    await service.deleteSet(50, 900, 1);
    expect(db.strengthSet.delete).toHaveBeenCalledWith({ where: { id: 900 } });
  });

  it("rejects over-limit BODYWEIGHT overrides at the service write boundary", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      resistanceType: RESISTANCE.BODYWEIGHT,
      session: { id: 50, status: SESSION_STATUS.ACTIVE },
      sets: [],
    });
    await expect(service.createSet(50, 501, {
      reps: 10,
      weightKg: null,
      loadAccountingOverride: { additionalLoadKg: 1e308 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.create).not.toHaveBeenCalled();

    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      setNumber: 1,
      reps: 10,
      weightKg: null,
      bandNominalResistanceKg: null,
      rir: null,
      comment: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:09:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
      loadAccountingOverride: null,
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.BODYWEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    await expect(service.updateSet(50, 900, {
      loadAccountingOverride: { assistanceLoadKg: 2_000.01 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.update).not.toHaveBeenCalled();
  });

  it("rejects bodyweight load overrides on an external category", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501, sessionId: 50, resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      session: { id: 50, status: SESSION_STATUS.ACTIVE }, sets: [],
    });
    await expect(service.createSet(50, 501, {
      reps: 10, weightKg: 20, loadAccountingOverride: { additionalLoadKg: 5 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.create).not.toHaveBeenCalled();
  });

  it("rejects category-mismatched assistance and additional-load overrides at the service boundary", async () => {
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501, sessionId: 50, resistanceType: RESISTANCE.BODYWEIGHT,
      session: { id: 50, status: SESSION_STATUS.ACTIVE }, sets: [],
    });
    await expect(service.createSet(50, 501, {
      reps: 8,
      weightKg: null,
      loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -10 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    await expect(service.createSet(50, 501, {
      reps: 8,
      weightKg: null,
      loadAccountingOverride: { assistanceLoadKg: 10 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.create).not.toHaveBeenCalled();

    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501, sessionId: 50, resistanceType: RESISTANCE.ASSISTANCE,
      session: { id: 50, status: SESSION_STATUS.ACTIVE }, sets: [],
    });
    await expect(service.createSet(50, 501, {
      reps: 8,
      weightKg: null,
      loadAccountingOverride: { additionalLoadKg: 0 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.create).not.toHaveBeenCalled();

    db.strengthSet.findFirst.mockResolvedValue({
      id: 900,
      setNumber: 1,
      reps: 8,
      weightKg: null,
      bandNominalResistanceKg: null,
      rir: null,
      comment: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:09:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
      loadAccountingOverride: null,
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.BODYWEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    await expect(service.updateSet(50, 900, {
      loadAccountingOverride: { assistanceLoadKg: 10 },
    }, 1)).rejects.toBeInstanceOf(SetValidationError);
    expect(db.strengthSet.update).not.toHaveBeenCalled();
  });

  it("preserves a legacy raw override when service and repository receive an omitted override PATCH", async () => {
    const rawOverride = {
      assistanceLoadKg: 20,
      equipmentSetupId: "rings",
      inventoryCount: 2,
    };
    const storedSet = {
      id: 900,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 10,
      weightKg: null,
      bandNominalResistanceKg: null,
      rir: 2,
      comment: "before",
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:09:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
      loadAccountingOverride: rawOverride,
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.BODYWEIGHT,
        sessionId: 50,
        session: { id: 50, status: SESSION_STATUS.ACTIVE, entryMode: ENTRY_MODE.LIVE },
      },
    };
    vi.spyOn(repo, "findSetForSession").mockResolvedValue(storedSet as never);
    vi.spyOn(repo, "getSession").mockResolvedValue(sessionDetail({ status: SESSION_STATUS.ACTIVE }) as never);
    const repositoryUpdate = vi.spyOn(repo, "updateSet");
    db.strengthSet.findFirst.mockResolvedValue(storedSet);
    db.strengthSet.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...storedSet,
      ...data,
    }));

    const updated = await service.updateSet(50, 900, { rir: 3, comment: "after" }, 1);

    expect(updated).toMatchObject({
      rir: 3,
      comment: "after",
      completedAt: "2026-09-17T16:10:00.000Z",
      createdAt: "2026-09-17T16:09:00.000Z",
      loadAccountingOverride: rawOverride,
    });
    expect(repositoryUpdate).toHaveBeenCalledWith(expect.objectContaining({
      rir: 3,
      comment: "after",
    }));
    expect(repositoryUpdate).not.toHaveBeenCalledWith(expect.objectContaining({
      reps: expect.anything(),
      weightKg: expect.anything(),
      bandNominalResistanceKg: expect.anything(),
    }));
    const persistedMutation = db.strengthSet.update.mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(Object.hasOwn(persistedMutation.data, "loadAccountingOverride")).toBe(false);
    expect(db.strengthSet.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rir: 3, comment: "after" }),
    }));
  });

  it("creates, edits, and clears optional RIR on live sets; rejects invalid RIR", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail());
    db.strengthSessionExercise.findFirst.mockResolvedValue({
      id: 501,
      sessionId: 50,
      resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
      session: { id: 50, status: SESSION_STATUS.ACTIVE },
      sets: [],
    });
    db.strengthSet.create.mockResolvedValue({
      id: 901,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 8,
      weightKg: decimal(40),
      bandNominalResistanceKg: null,
      rir: 1,
      restBeforeSeconds: 90,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:10:00Z"),
      updatedAt: new Date("2026-09-17T16:10:00Z"),
    });

    const created = await service.createSet(50, 501, { reps: 8, weightKg: 40, rir: 1, restBeforeSeconds: 90 }, 1);
    expect(created.rir).toBe(1);
    expect(created.restBeforeSeconds).toBe(90);
    expect(db.strengthSet.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rir: 1, restBeforeSeconds: 90 }),
    }));

    await expect(
      service.createSet(50, 501, { reps: 8, weightKg: 40, rir: 11 }, 1),
    ).rejects.toBeInstanceOf(SetValidationError);

    db.strengthSet.findFirst.mockResolvedValue({
      id: 901,
      reps: 8,
      weightKg: decimal(40),
      bandNominalResistanceKg: null,
      rir: 1,
      restBeforeSeconds: 90,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 901,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 8,
      weightKg: decimal(40),
      bandNominalResistanceKg: null,
      rir: 0,
      restBeforeSeconds: 120,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:10:00Z"),
      updatedAt: new Date("2026-09-17T16:12:00Z"),
    });

    const edited = await service.updateSet(50, 901, { rir: 0, restBeforeSeconds: 120 }, 1);
    expect(edited.rir).toBe(0);
    expect(edited.restBeforeSeconds).toBe(120);
    expect(db.strengthSet.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rir: 0, restBeforeSeconds: 120 }),
    }));

    db.strengthSet.findFirst.mockResolvedValue({
      id: 901,
      reps: 8,
      weightKg: decimal(40),
      bandNominalResistanceKg: null,
      rir: 0,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      sessionExercise: {
        id: 501,
        resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
        session: { id: 50, status: SESSION_STATUS.ACTIVE },
      },
    });
    db.strengthSet.update.mockResolvedValue({
      id: 901,
      sessionExerciseId: 501,
      setNumber: 1,
      reps: 8,
      weightKg: decimal(40),
      bandNominalResistanceKg: null,
      rir: null,
      completedAt: new Date("2026-09-17T16:10:00Z"),
      createdAt: new Date("2026-09-17T16:10:00Z"),
      updatedAt: new Date("2026-09-17T16:13:00Z"),
    });

    const cleared = await service.updateSet(50, 901, { rir: null }, 1);
    expect(cleared.rir).toBeNull();
  });

  it("finish is idempotent and keeps PENDING when no candidate", async () => {
    const completed = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.PENDING,
    });
    db.strengthDiarySession.findFirst.mockResolvedValue(completed);
    db.workout.findMany.mockResolvedValue([]);

    const first = requireFinishedSession(await service.finishSession(50, 1));
    const second = requireFinishedSession(await service.finishSession(50, 1));
    expect(first.status).toBe(SESSION_STATUS.COMPLETED);
    expect(first.matchStatus).toBe(MATCH_STATUS.PENDING);
    expect(second.matchStatus).toBe(MATCH_STATUS.PENDING);
    expect(db.strengthDiarySession.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: SESSION_STATUS.COMPLETED }),
    }));
  });

  it("returns the committed completed session without awaiting dependent publication", async () => {
    const active = withRecordedSet(sessionDetail({ matchMethod: MATCH_METHOD.MANUAL }));
    const completed = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchMethod: MATCH_METHOD.MANUAL,
    });
    const repository = {
      getSession: vi.fn()
        .mockResolvedValueOnce(active)
        .mockResolvedValueOnce(completed)
        .mockResolvedValueOnce(completed),
      materializeAccounting: vi.fn().mockResolvedValue(1),
    };
    const stalePublication = vi.fn().mockRejectedValue(new StaleStrengthEnergySourceError());
    const serviceWithStalePublication = new TrainingService(
      prisma,
      repository as never,
      stalePublication,
    );

    const result = requireFinishedSession(await serviceWithStalePublication.finishSession(50, 1));

    expect(result.status).toBe(SESSION_STATUS.COMPLETED);
    expect(repository.materializeAccounting).toHaveBeenCalledTimes(2);
    expect(stalePublication).not.toHaveBeenCalled();
  });
});

describe("TrainingService matching cases", () => {
  let db: MockDb;
  let service: TrainingService;

  beforeEach(() => {
    db = buildDb();
    const repo = new TrainingRepository(db as never);
    vi.spyOn(repo, "materializeAccounting").mockResolvedValue(1);
    service = new TrainingService(db as never, repo);
  });

  function completedPending() {
    return sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedWorkoutId: null,
      matchedWorkout: null,
    });
  }

  it("case 1/3: finish with unique strong Garmin strength → MATCHED AUTO", async () => {
    const active = withRecordedSet(sessionDetail());
    const matched = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: 77,
      matchedAt: new Date("2026-09-17T18:00:00Z"),
      matchedWorkout: {
        id: 77,
        type: "Traditional Strength Training",
        startAt: new Date("2026-09-17T16:04:00Z"),
        endAt: new Date("2026-09-17T17:17:00Z"),
        durationMinutes: 73,
        activeEnergyKcal: 410,
        externalId: "g-1",
      },
    });

    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(active)
      .mockResolvedValueOnce(sessionDetail({
        status: SESSION_STATUS.COMPLETED,
        webEndedAt: new Date("2026-09-17T17:18:00Z"),
      }))
      // applyMatchResult reads the scoped session inside its transaction,
      // then finishSession reloads the committed DTO.
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(matched);
    db.workout.findMany.mockResolvedValue([{
      id: 77,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 410,
      externalId: "g-1",
      matchedDiarySession: null,
    }]);
    db.strengthDiarySession.update.mockResolvedValue({});

    const result = requireFinishedSession(await service.finishSession(50, 1));
    expect(result.matchStatus).toBe(MATCH_STATUS.MATCHED);
    expect(result.matchMethod).toBe(MATCH_METHOD.AUTO);
    expect(result.matchedWorkoutId).toBe(77);
  });

  it("case 2: delayed sync matches PENDING completed session", async () => {
    const applyMatchResult = vi.spyOn(
      (service as unknown as { repo: TrainingRepository }).repo,
      "applyMatchResult",
    );
    db.strengthDiarySession.findMany.mockResolvedValue([{
      id: 50,
      webStartedAt: new Date("2026-09-17T16:02:00Z"),
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchMethod: null,
      matchedWorkoutId: null,
    }]);
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(completedPending())
      .mockResolvedValueOnce(completedPending());
    db.workout.findMany.mockResolvedValue([{
      id: 77,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 410,
      externalId: "g-1",
      matchedDiarySession: null,
    }]);
    db.strengthDiarySession.update.mockResolvedValue({});

    await service.afterHealthSyncMatch("2026-09-17", { profileId: 1, timezone: "UTC" });
    expect(db.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        matchStatus: MATCH_STATUS.MATCHED,
        matchMethod: MATCH_METHOD.AUTO,
        matchedWorkoutId: 77,
      }),
    }));
    expect(applyMatchResult).toHaveBeenCalledWith(expect.objectContaining({ deadlineMode: "health-fast" }));
  });

  it("keeps Health-triggered matching out of the Training physiology rebuild path", async () => {
    const firstStartedAt = new Date("2026-09-17T10:00:00.000Z");
    const secondStartedAt = new Date("2026-09-17T16:00:00.000Z");
    const sessions = [
      { id: 50, webStartedAt: firstStartedAt },
      { id: 51, webStartedAt: secondStartedAt },
    ].map((session) => ({
      ...session,
      status: SESSION_STATUS.COMPLETED,
      entryMode: ENTRY_MODE.LIVE,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: 77,
    }));
    const repository = {
      findPendingCompletedSessionsOverlapping: vi.fn().mockResolvedValue(sessions),
      getSession: vi.fn(async (id: number) => sessions.find((session) => session.id === id)),
    };
    const strengthShadow = vi.fn()
      .mockRejectedValueOnce(new Error("first session shadow failed"))
      .mockResolvedValueOnce(undefined);
    const serviceWithProductionDependencies = new TrainingService(prisma, repository as never, async () => {}, strengthShadow);
    const relativeRefresh = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(serviceWithProductionDependencies, "refreshRelativeMuscleAfterEventChange", {
      value: relativeRefresh,
    });
    await expect(serviceWithProductionDependencies.afterHealthSyncMatch("2026-09-17", { profileId: 1, timezone: "UTC" }))
      .resolves.toBe(true);
    expect(strengthShadow).not.toHaveBeenCalled();
    expect(relativeRefresh).not.toHaveBeenCalled();
  });

  it("case 5: stepper is excluded from auto-match candidates", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(completedPending());
    db.workout.findMany.mockResolvedValue([{
      id: 88,
      type: "Stair Climbing",
      startAt: new Date("2026-09-17T16:02:00Z"),
      endAt: new Date("2026-09-17T17:18:00Z"),
      durationMinutes: 76,
      activeEnergyKcal: 200,
      externalId: "stair-1",
      matchedDiarySession: null,
    }]);
    db.strengthDiarySession.update.mockResolvedValue({});

    await service.finishSession(50, 1);
    expect(db.strengthDiarySession.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ matchStatus: MATCH_STATUS.MATCHED }),
    }));
  });

  it("case 6: MANUAL match is sticky and skipped by later AUTO sync", async () => {
    db.strengthDiarySession.findMany.mockResolvedValue([{
      id: 50,
      webStartedAt: new Date("2026-09-17T16:02:00Z"),
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: 77,
    }]);
    // afterHealthSyncMatch filters matchMethod !== MANUAL in query; still guard in tryAutoMatch
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: 77,
    }));
    db.workout.findMany.mockResolvedValue([{
      id: 99,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 500,
      externalId: "other",
      matchedDiarySession: null,
    }]);

    await service.afterHealthSyncMatch("2026-09-17", { profileId: 1, timezone: "UTC" });
    // Query already excludes MANUAL; no auto overwrite update for MATCHED MANUAL.
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
  });

  it("keeps a no-sync decision final while exposing a later Garmin workout for manual review", async () => {
    const unmatched = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      entryMode: ENTRY_MODE.LIVE,
      webStartedAt: new Date("2026-09-17T16:02:00Z"),
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.MANUAL,
      matchedWorkoutId: null,
      matchedAt: new Date("2026-09-17T17:20:00Z"),
    });
    db.strengthDiarySession.findMany.mockResolvedValue([unmatched]);
    db.workout.findMany.mockResolvedValue([{
      id: 99,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 500,
      externalId: "late-garmin-workout",
      matchedDiarySession: null,
    }]);
    const reviewRepository = {
      getSession: vi.fn().mockResolvedValue(unmatched),
      findWorkoutsNearInterval: vi.fn().mockResolvedValue([{}]),
      toMatchCandidateDtos: vi.fn().mockReturnValue([{
        id: 99,
        type: "Traditional Strength Training",
        alreadyMatched: false,
      }]),
    };
    const reviewService = new TrainingService({} as never, reviewRepository as never);

    await service.afterHealthSyncMatch("2026-09-17", { profileId: 1, timezone: "UTC" });
    expect(db.strengthDiarySession.update).not.toHaveBeenCalled();
    expect(db.workout.findMany).not.toHaveBeenCalled();

    await expect(reviewService.listMatchCandidates(50, 1)).resolves.toEqual([
      expect.objectContaining({ id: 99 }),
    ]);
    expect(reviewRepository.findWorkoutsNearInterval).toHaveBeenCalledTimes(1);
    expect(reviewRepository.getSession).toHaveBeenCalledWith(50, 1);
  });

  it("case 7: same Garmin workout cannot link to two diary sessions", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.AMBIGUOUS,
    }));
    db.workout.findFirst.mockResolvedValue({
      id: 77,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      matchedDiarySession: { id: 51 },
    });

    await expect(service.manualMatch(50, { workoutId: 77 }, 1)).rejects.toBeInstanceOf(
      WorkoutAlreadyMatchedError,
    );
  });

  it("case 8: repeated match apply stays 1:1 (idempotent MATCHED)", async () => {
    const matched = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: 77,
      matchedWorkout: {
        id: 77,
        type: "Traditional Strength Training",
        startAt: new Date("2026-09-17T16:04:00Z"),
        endAt: new Date("2026-09-17T17:17:00Z"),
        durationMinutes: 73,
        activeEnergyKcal: 410,
        externalId: "g-1",
      },
    });
    db.strengthDiarySession.findFirst.mockResolvedValue(matched);
    db.workout.findMany.mockResolvedValue([{
      id: 77,
      type: "Traditional Strength Training",
      startAt: new Date("2026-09-17T16:04:00Z"),
      endAt: new Date("2026-09-17T17:17:00Z"),
      durationMinutes: 73,
      activeEnergyKcal: 410,
      externalId: "g-1",
      matchedDiarySession: { id: 50 },
    }]);

    const again = requireFinishedSession(await service.finishSession(50, 1));
    expect(again.matchedWorkoutId).toBe(77);
    expect(db.strengthDiarySession.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ matchedWorkoutId: 77 }),
    }));
  });

  it("case 9: finish without candidate stays PENDING not UNMATCHED", async () => {
    const active = withRecordedSet(sessionDetail());
    const pending = sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.PENDING,
    });
    db.strengthDiarySession.findFirst
      .mockResolvedValueOnce(active)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending);
    db.workout.findMany.mockResolvedValue([]);
    db.strengthDiarySession.update.mockResolvedValue({});

    const result = requireFinishedSession(await service.finishSession(50, 1));
    expect(result.matchStatus).toBe(MATCH_STATUS.PENDING);
    expect(result.matchMethod).toBeNull();
  });

  it("source separation: diary DTO keeps snapshot/sets separate from matched workout fields", async () => {
    db.strengthDiarySession.findFirst.mockResolvedValue(sessionDetail({
      status: SESSION_STATUS.COMPLETED,
      webEndedAt: new Date("2026-09-17T17:18:00Z"),
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: 77,
      matchedWorkout: {
        id: 77,
        type: "Traditional Strength Training",
        startAt: new Date("2026-09-17T16:04:00Z"),
        endAt: new Date("2026-09-17T17:17:00Z"),
        durationMinutes: 73,
        activeEnergyKcal: 410,
        externalId: "g-1",
      },
      exercises: [
        {
          id: 501,
          sourceExerciseCatalogId: 1,
          sourceExerciseCatalog: { stableKey: "seated_dumbbell_press" },
          snapshotExerciseName: "Жим гантелей сидячи",
          sortOrder: 0,
          plannedSets: 3,
          resistanceType: RESISTANCE.EXTERNAL_WEIGHT,
          origin: EXERCISE_ORIGIN.PLANNED,
          muscleMappingSnapshot: null,
          sets: [{
            id: 900,
            sessionExerciseId: 501,
            setNumber: 1,
            reps: 12,
            weightKg: decimal(30),
            bandNominalResistanceKg: null,
            rir: null,
            completedAt: new Date("2026-09-17T16:10:00Z"),
            createdAt: new Date("2026-09-17T16:10:00Z"),
            updatedAt: new Date("2026-09-17T16:10:00Z"),
          }],
        },
      ],
    }));

    const session = await service.getSession(50, 1);
    expect(session?.webStartedAt).toBe("2026-09-17T16:02:00.000Z");
    expect(session?.exercises[0]?.sets[0]?.weightKg).toBe(30);
    expect(session?.exercises[0]?.sets[0]?.rir).toBeNull();
    expect(session?.matchedWorkout?.activeEnergyKcal).toBe(410);
    expect(session?.matchedWorkout?.startAt).toBe("2026-09-17T16:04:00.000Z");
    expect(session?.ordinaryTonnageKg).toBe(720);
  });

  it("hides the current match and already-matched Garmin candidates", async () => {
    const repo = {
      getSession: vi.fn().mockResolvedValue({
        webStartedAt: "2026-09-19T15:00:00.000Z",
        webEndedAt: "2026-09-19T16:20:00.000Z",
        matchedWorkoutId: 10,
      }),
      findWorkoutsNearInterval: vi.fn().mockResolvedValue([]),
      toMatchCandidateDtos: vi.fn().mockReturnValue([
        { id: 10, type: "Traditional Strength Training", alreadyMatched: false },
        { id: 11, type: "Traditional Strength Training", alreadyMatched: true },
        { id: 12, type: "Traditional Strength Training", alreadyMatched: false },
        { id: 13, type: "Stair Climbing", alreadyMatched: false },
      ]),
    };
    const isolated = new TrainingService({} as never, repo as never);
    await expect(isolated.listMatchCandidates(42, 1)).resolves.toEqual([
      expect.objectContaining({ id: 12 }),
    ]);
  });
});
