import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const EXPECTED_DATABASE = "bodycast_t3_retrospective_test";
const EXPECTED_ROLE = "bodycast_t3_test";
const EXPECTED_PORT = "55439";

function requireDisposableLoopbackDatabase(): void {
  if (process.env.BODYCAST_T3_RETROSPECTIVE_TEST !== "1") {
    throw new Error("Manual retrospective integration tests require BODYCAST_T3_RETROSPECTIVE_TEST=1.");
  }
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("Manual retrospective integration tests require an explicit disposable DATABASE_URL.");
  }
  if (url.protocol !== "postgresql:"
    || url.hostname !== "127.0.0.1"
    || url.port !== EXPECTED_PORT
    || decodeURIComponent(url.username) !== EXPECTED_ROLE
    || decodeURIComponent(url.pathname.slice(1)) !== EXPECTED_DATABASE
    || url.search
    || url.hash) {
    throw new Error("Manual retrospective integration tests accept only the exact disposable loopback test database.");
  }
}

requireDisposableLoopbackDatabase();

const { PrismaClient } = await import("@prisma/client");
const { TrainingRepository } = await import("@/modules/training/training.repository");
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const profileId = 992_031;
let catalogExerciseId: number;

function request(operationId: string, comment: string | null = "first set") {
  return {
    profileId,
    programId: null,
    programVersionId: null,
    trainingLocalDate: "2026-04-03",
    catalogExerciseId,
    operationId,
    payloadDigest: "a".repeat(64),
    firstSet: {
      reps: 8,
      weightKg: 20,
      bandNominalResistanceKg: null,
      rir: null,
      restBeforeSeconds: null,
      comment,
      loadAccountingOverride: null,
    },
    exercises: [{
      sourceExerciseCatalogId: catalogExerciseId,
      snapshotExerciseName: "Retrospective test exercise",
      sortOrder: 0,
      plannedSets: 3,
      resistanceType: "EXTERNAL_WEIGHT" as const,
      muscleMappingSnapshot: Prisma.JsonNull,
      loadAccountingConfigSnapshot: null,
    }],
  };
}

describe("manual retrospective first-set PostgreSQL transaction", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity[0]?.databaseName !== EXPECTED_DATABASE || identity[0]?.databaseUser !== EXPECTED_ROLE) {
      throw new Error("Manual retrospective integration test connected outside its exact disposable database identity.");
    }
    if (await prisma.profile.findUnique({ where: { id: profileId }, select: { id: true } })) {
      throw new Error("Manual retrospective fixture profile already exists; refusing to reuse it.");
    }
    await prisma.profile.create({ data: { id: profileId } });
    const exercise = await prisma.exerciseCatalog.create({
      data: { profileId, name: "Retrospective test exercise", stableKey: "t3_retrospective_test_exercise" },
      select: { id: true },
    });
    catalogExerciseId = exercise.id;
  }, 30_000);

  afterAll(async () => {
    try {
      await prisma.trainingSourceChange.deleteMany({ where: { profileId } });
      await prisma.trainingRefreshJob.deleteMany({ where: { profileId } });
      await prisma.strengthDiarySession.deleteMany({ where: { profileId } });
      await prisma.trainingSetCreateOperation.deleteMany({ where: { profileId } });
      await prisma.exerciseCatalog.deleteMany({ where: { profileId } });
      await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId } });
      await prisma.profile.deleteMany({ where: { id: profileId } });
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  it("commits the first set atomically, rolls back failures, and replays one operation id", async () => {
    const repository = new TrainingRepository(prisma);
    const failedOperationId = "a0c3f6b2-7b77-4e8d-a415-4297e6ea6f31";
    await expect(repository.createManualRetrospectiveSessionWithFirstSet(
      request(failedOperationId, "x".repeat(281)),
    )).rejects.toBeTruthy();

    expect(await prisma.strengthDiarySession.count({ where: { profileId, entryMode: "MANUAL_RETROSPECTIVE" } })).toBe(0);
    expect(await prisma.trainingSetCreateOperation.count({ where: { profileId, operationId: failedOperationId } })).toBe(0);

    const operationId = "a0c3f6b2-7b77-4e8d-a415-4297e6ea6f32";
    const committed = await repository.createManualRetrospectiveSessionWithFirstSet(request(operationId));
    expect(committed.session).toMatchObject({
      entryMode: "MANUAL_RETROSPECTIVE",
      trainingLocalDate: "2026-04-03",
      effectiveAccountingAt: null,
      webStartedAt: null,
      webEndedAt: null,
      matchedWorkoutId: null,
    });
    expect(committed.set.completedAt).toBeNull();

    const replay = await repository.createManualRetrospectiveSessionWithFirstSet(request(operationId));
    expect(replay.session.id).toBe(committed.session.id);
    expect(replay.set.id).toBe(committed.set.id);
    expect(await prisma.strengthDiarySession.count({ where: { profileId, entryMode: "MANUAL_RETROSPECTIVE" } })).toBe(1);
    expect(await prisma.strengthSet.count({ where: { sessionExercise: { sessionId: committed.session.id } } })).toBe(1);
    expect(await prisma.trainingSetCreateOperation.count({ where: { profileId, operationId } })).toBe(1);
  }, 30_000);
});
