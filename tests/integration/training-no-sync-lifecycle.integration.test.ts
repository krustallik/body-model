import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: async () => ({ profileId: 992_042, userId: "t3-other-profile", method: "session" }),
  isTrustedOrigin: () => true,
  originRejected: () => Response.json({ error: "origin_not_allowed" }, { status: 403 }),
}));

const ALLOWED_DATABASE_IDENTITIES = [
  { database: "bodycast_t3_nosync_test", role: "bodycast_t3_nosync", port: "55447" },
  { database: "bodycast_training_postcommit_test", role: "bodycast_test_runner", port: "55435" },
] as const;
const PROFILE_ID = 992_041;
const OTHER_PROFILE_ID = 992_042;

function requireDisposableLoopbackDatabase(): void {
  if (process.env.BODYCAST_T3_NOSYNC_TEST !== "1") {
    throw new Error("Training no-sync lifecycle integration requires BODYCAST_T3_NOSYNC_TEST=1.");
  }
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("Training no-sync lifecycle integration requires an explicit disposable DATABASE_URL.");
  }
  const isAllowedIdentity = ALLOWED_DATABASE_IDENTITIES.some((identity) =>
    url.port === identity.port
      && decodeURIComponent(url.username) === identity.role
      && decodeURIComponent(url.pathname.slice(1)) === identity.database);
  if (url.protocol !== "postgresql:"
    || url.hostname !== "127.0.0.1"
    || !isAllowedIdentity
    || url.search
    || url.hash) {
    throw new Error("Training no-sync lifecycle integration accepts only its exact disposable loopback database.");
  }
}

requireDisposableLoopbackDatabase();

const { PrismaClient } = await import("@prisma/client");
const { TrainingService } = await import("@/modules/training/training.service");
const { POST: postManualMatch } = await import("@/app/api/v1/training/sessions/[id]/match/route");
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let programId: number | null = null;
let sessionId: number | null = null;
let workoutId: number | null = null;
let dailyHealthDataId: number | null = null;
let databaseIdentityVerified = false;
let fixtureCreated = false;

describe("Training no-sync lifecycle PostgreSQL persistence", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    const verifiedIdentity = ALLOWED_DATABASE_IDENTITIES.some((allowed) =>
      identity[0]?.databaseName === allowed.database && identity[0]?.databaseUser === allowed.role);
    if (!verifiedIdentity) {
      throw new Error("Training no-sync lifecycle integration connected outside its exact disposable database identity.");
    }
    databaseIdentityVerified = true;
    if (await prisma.profile.findFirst({ where: { id: { in: [PROFILE_ID, OTHER_PROFILE_ID] } }, select: { id: true } })) {
      throw new Error("Training no-sync lifecycle fixture profile already exists; refusing to reuse it.");
    }
    await prisma.profile.createMany({ data: [{ id: PROFILE_ID }, { id: OTHER_PROFILE_ID }] });
    fixtureCreated = true;
    await prisma.exerciseCatalog.create({
      data: { profileId: PROFILE_ID, name: "No-sync lifecycle test exercise", stableKey: "t3_no_sync_test_exercise" },
    });
  }, 30_000);

  afterAll(async () => {
    try {
      if (!databaseIdentityVerified || !fixtureCreated) return;
      await prisma.trainingSetCreateOperation.deleteMany({ where: { profileId: PROFILE_ID } });
      if (sessionId !== null) await prisma.strengthDiarySession.deleteMany({ where: { profileId: PROFILE_ID, id: sessionId } });
      if (workoutId !== null) await prisma.workout.deleteMany({ where: { profileId: PROFILE_ID, id: workoutId } });
      if (dailyHealthDataId !== null) await prisma.dailyHealthData.deleteMany({ where: { profileId: PROFILE_ID, id: dailyHealthDataId } });
      if (programId !== null) await prisma.trainingProgram.deleteMany({ where: { profileId: PROFILE_ID, id: programId } });
      await prisma.exerciseCatalog.deleteMany({ where: { profileId: PROFILE_ID } });
      await prisma.trainingSourceChange.deleteMany({ where: { profileId: PROFILE_ID } });
      await prisma.trainingRefreshJob.deleteMany({ where: { profileId: PROFILE_ID } });
      await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: PROFILE_ID } });
      await prisma.profile.deleteMany({ where: { id: { in: [PROFILE_ID, OTHER_PROFILE_ID] } } });
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  it("keeps no-sync manual, exposes a late workout for review, and permits explicit match after resume", async () => {
    const service = new TrainingService(prisma);
    const catalogExercise = await prisma.exerciseCatalog.findFirstOrThrow({
      where: { profileId: PROFILE_ID, stableKey: "t3_no_sync_test_exercise" },
      select: { id: true },
    });
    const program = await service.createProgram({
      name: "T3 no-sync lifecycle test",
      exercises: [{ catalogId: catalogExercise.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
    }, PROFILE_ID);
    programId = program.id;

    const session = await service.startSession(program.id, PROFILE_ID, "UTC");
    sessionId = session.id;
    await service.createSet(session.id, session.exercises[0]!.id, { reps: 8, weightKg: 20 }, PROFILE_ID);
    const finished = await service.finishSession(session.id, PROFILE_ID);
    expect(finished?.matchStatus).toBe("PENDING");

    const date = "2026-12-03";
    const startAt = new Date(`${date}T10:00:00.000Z`);
    const endAt = new Date(`${date}T11:00:00.000Z`);
    await prisma.strengthDiarySession.update({
      where: { id: session.id },
      data: { webStartedAt: startAt, webEndedAt: endAt, effectiveAccountingAt: startAt },
    });
    const day = await prisma.dailyHealthData.create({
      data: { profileId: PROFILE_ID, date, rawPayload: Prisma.JsonNull, workoutFeedObserved: true },
      select: { id: true },
    });
    dailyHealthDataId = day.id;
    const noSync = await service.manualMatch(session.id, { workoutId: null }, PROFILE_ID);
    expect(noSync).toMatchObject({ matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedWorkoutId: null });
    await expect(service.manualMatch(session.id, { workoutId: null }, OTHER_PROFILE_ID)).rejects.toMatchObject({ code: "session_not_found" });

    const lateWorkout = await prisma.workout.create({
      data: {
        profileId: PROFILE_ID,
        dailyHealthDataId: day.id,
        sourceIdentity: "ext:t3-no-sync-late-workout",
        externalId: "t3-no-sync-late-workout",
        type: "Traditional Strength Training",
        startAt: new Date(`${date}T10:05:00.000Z`),
        endAt: new Date(`${date}T10:55:00.000Z`),
      },
      select: { id: true },
    });
    workoutId = lateWorkout.id;

    const crossProfileResponse = await postManualMatch(new Request(
      `http://localhost/api/v1/training/sessions/${session.id}/match`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost" },
        body: JSON.stringify({ workoutId: lateWorkout.id }),
      },
    ), { params: Promise.resolve({ id: String(session.id) }) });
    expect(crossProfileResponse.status).toBe(404);
    await expect(crossProfileResponse.json()).resolves.toEqual({ error: "session_not_found" });
    await expect(prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id: session.id },
      select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
    })).resolves.toEqual({ matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedWorkoutId: null });

    await service.afterHealthSyncMatch(date, { profileId: PROFILE_ID, timezone: "UTC" });
    const stillNoSync = await prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id: session.id },
      select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
    });
    expect(stillNoSync).toEqual({ matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedWorkoutId: null });
    await expect(service.listMatchCandidates(session.id, PROFILE_ID)).resolves.toEqual([
      expect.objectContaining({ id: lateWorkout.id, alreadyMatched: false }),
    ]);

    const resumed = await service.manualMatch(session.id, { action: "resume-pending" }, PROFILE_ID);
    expect(resumed).toMatchObject({ matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null });
    const explicitlyMatched = await service.manualMatch(session.id, { workoutId: lateWorkout.id }, PROFILE_ID);
    expect(explicitlyMatched).toMatchObject({
      matchStatus: "MATCHED",
      matchMethod: "MANUAL",
      matchedWorkoutId: lateWorkout.id,
    });
    await service.afterHealthSyncMatch(date, { profileId: PROFILE_ID, timezone: "UTC" });
    const afterRepeatedSync = await prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id: session.id },
      select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
    });
    expect(afterRepeatedSync).toEqual({ matchStatus: "MATCHED", matchMethod: "MANUAL", matchedWorkoutId: lateWorkout.id });
    expect(await prisma.strengthDiarySession.count({ where: { profileId: PROFILE_ID, matchedWorkoutId: lateWorkout.id } })).toBe(1);
  }, 30_000);
});
