import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const EXPECTED_DATABASE = "bodycast_t1_reorder_test";
const EXPECTED_ROLE = "bodycast_t1_runner";
const EXPECTED_PORT = "55442";
const profileId = 991_441;

function requireDisposableDatabase(): void {
  if (process.env.BODYCAST_T1_REORDER_TEST !== "1") {
    throw new Error("Session reorder integration requires BODYCAST_T1_REORDER_TEST=1.");
  }
  const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
  const parsed = new URL(databaseUrl);
  if (parsed.hostname !== "127.0.0.1"
    || parsed.port !== EXPECTED_PORT
    || decodeURIComponent(parsed.username) !== EXPECTED_ROLE
    || decodeURIComponent(parsed.pathname.slice(1)) !== EXPECTED_DATABASE) {
    throw new Error("Session reorder integration accepts only its exact disposable loopback database.");
  }
}

requireDisposableDatabase();

const { prisma } = await import("@/lib/db/prisma");
const { TrainingRepository } = await import("@/modules/training/training.repository");
const { TrainingService } = await import("@/modules/training/training.service");
const training = new TrainingService(prisma, new TrainingRepository(prisma));
let profileCreated = false;

describe("dynamic session reorder persistence on isolated PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity[0]?.databaseName !== EXPECTED_DATABASE || identity[0]?.databaseUser !== EXPECTED_ROLE) {
      throw new Error("Session reorder integration connected outside its exact disposable database identity.");
    }
    if (await prisma.profile.findUnique({ where: { id: profileId }, select: { id: true } })) {
      throw new Error("Reserved session-reorder fixture profile ID is occupied; refusing to reuse it.");
    }
    await prisma.profile.create({ data: { id: profileId } });
    profileCreated = true;
  }, 30_000);

  afterAll(async () => {
    try {
      if (profileCreated) {
        await prisma.strengthDiarySession.deleteMany({ where: { profileId } });
        await prisma.trainingSourceChange.deleteMany({ where: { profileId } });
        await prisma.trainingRefreshJob.deleteMany({ where: { profileId } });
        await prisma.trainingSetCreateOperation.deleteMany({ where: { profileId } });
        await prisma.profile.deleteMany({ where: { id: profileId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  it("persists a complete UI reorder without changing dynamic-session plannedSets", async () => {
    const session = await training.startDynamicSession(profileId, "Europe/Bratislava");
    const first = await prisma.strengthSessionExercise.create({
      data: {
        profileId,
        sessionId: session.id,
        snapshotExerciseName: "Synthetic reorder first",
        sortOrder: 0,
        plannedSets: 0,
        resistanceType: "BODYWEIGHT",
        origin: "EXTRA",
      },
      select: { id: true },
    });
    const second = await prisma.strengthSessionExercise.create({
      data: {
        profileId,
        sessionId: session.id,
        snapshotExerciseName: "Synthetic reorder second",
        sortOrder: 1,
        plannedSets: 0,
        resistanceType: "BODYWEIGHT",
        origin: "EXTRA",
      },
      select: { id: true },
    });

    const reordered = await training.reorderSessionExercises(session.id, {
      exerciseIds: [second.id, first.id],
    }, profileId);
    expect(reordered.exercises.map(({ id }) => id)).toEqual([second.id, first.id]);

    const persisted = await prisma.strengthSessionExercise.findMany({
      where: { profileId, sessionId: session.id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, plannedSets: true },
    });
    expect(persisted).toEqual([
      { id: second.id, plannedSets: 0 },
      { id: first.id, plannedSets: 0 },
    ]);
    const reloaded = await training.getSession(session.id, profileId);
    if (!reloaded) throw new Error("Reordered session disappeared before reload.");
    expect(reloaded.exercises.map(({ id }) => id)).toEqual([second.id, first.id]);
  }, 30_000);
});
