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
let databaseIdentityVerified = false;
let fixtureCreated = false;
const extraProgramIds: number[] = [];
const extraSessionIds: number[] = [];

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
      await prisma.strengthDiarySession.deleteMany({ where: { profileId: PROFILE_ID, id: { in: extraSessionIds } } });
      if (sessionId !== null) await prisma.strengthDiarySession.deleteMany({ where: { profileId: PROFILE_ID, id: sessionId } });
      await prisma.workout.deleteMany({ where: { profileId: PROFILE_ID } });
      await prisma.dailyHealthData.deleteMany({ where: { profileId: PROFILE_ID } });
      if (programId !== null) await prisma.trainingProgram.deleteMany({ where: { profileId: PROFILE_ID, id: programId } });
      await prisma.trainingProgram.deleteMany({ where: { profileId: PROFILE_ID, id: { in: extraProgramIds } } });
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

  it("worker finalizes 24-hour Garmin waits with the browser closed and preserves recorded sets", async () => {
    const service = new TrainingService(prisma);
    const catalogExercise = await prisma.exerciseCatalog.findFirstOrThrow({
      where: { profileId: PROFILE_ID, stableKey: "t3_no_sync_test_exercise" },
      select: { id: true },
    });
    const program = await service.createProgram({
      name: "Garmin timeout test",
      exercises: [{ catalogId: catalogExercise.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
    }, PROFILE_ID);
    extraProgramIds.push(program.id);

    const overdue = await service.startSession(program.id, PROFILE_ID, "UTC");
    extraSessionIds.push(overdue.id);
    await service.createSet(overdue.id, overdue.exercises[0]!.id, { reps: 8, weightKg: 20 }, PROFILE_ID);
    await service.finishSession(overdue.id, PROFILE_ID);

    const recent = await service.startSession(program.id, PROFILE_ID, "UTC");
    extraSessionIds.push(recent.id);
    await service.createSet(recent.id, recent.exercises[0]!.id, { reps: 9, weightKg: 22 }, PROFILE_ID);
    await service.finishSession(recent.id, PROFILE_ID);

    const now = new Date("2026-12-08T12:00:00.000Z");
    const overdueEnd = new Date(now.getTime() - 25 * 60 * 60_000);
    const recentEnd = new Date(now.getTime() - 23 * 60 * 60_000);
    await prisma.strengthDiarySession.update({
      where: { id: overdue.id },
      data: {
        webStartedAt: new Date(overdueEnd.getTime() - 60 * 60_000),
        webEndedAt: overdueEnd,
        effectiveAccountingAt: new Date(overdueEnd.getTime() - 60 * 60_000),
      },
    });
    await prisma.strengthDiarySession.update({
      where: { id: recent.id },
      data: {
        webStartedAt: new Date(recentEnd.getTime() - 60 * 60_000),
        webEndedAt: recentEnd,
        effectiveAccountingAt: new Date(recentEnd.getTime() - 60 * 60_000),
      },
    });

    // Exercise the server-side sweep used at the start of each worker poll; no browser request is involved.
    const { finalizeExpiredPendingMatchWaits } = await import("@/modules/training/training-refresh-worker");
    await expect(finalizeExpiredPendingMatchWaits(now)).resolves.toBe(1);

    const oldState = await prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id: overdue.id },
      select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true, exercises: { select: { sets: { select: { id: true, reps: true, weightKg: true } } } } },
    });
    expect(oldState).toMatchObject({
      matchStatus: "UNMATCHED",
      matchMethod: "AUTO",
      matchedWorkoutId: null,
      exercises: [{ sets: [{ reps: 8 }] }],
    });
    expect(oldState.exercises[0]?.sets).toHaveLength(1);
    expect(oldState.exercises[0]?.sets[0]?.weightKg?.toNumber()).toBe(20);
    await expect(prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id: recent.id },
      select: { matchStatus: true, matchMethod: true },
    })).resolves.toEqual({ matchStatus: "PENDING", matchMethod: null });
    await expect(finalizeExpiredPendingMatchWaits(now)).resolves.toBe(0);

    // The watch sends the workout after the 24-hour wait ended: the same sweep links it.
    const day = await prisma.dailyHealthData.create({
      data: { profileId: PROFILE_ID, date: "2026-12-07", rawPayload: {} }, select: { id: true },
    });
    const workoutOf = (startAt: Date, endAt: Date, sourceIdentity: string) => prisma.workout.create({
      data: {
        profileId: PROFILE_ID, dailyHealthDataId: day.id, sourceIdentity, type: "Traditional Strength Training",
        startAt, endAt, durationMinutes: Math.round((endAt.getTime() - startAt.getTime()) / 60_000), activeEnergyKcal: 300,
      },
      select: { id: true },
    });
    const late = await workoutOf(new Date(overdueEnd.getTime() - 59 * 60_000), new Date(overdueEnd.getTime() + 5 * 60_000), "late-watch-1");
    const listed = await service.listHistoricalStrengthWorkouts({ profileId: PROFILE_ID, limit: 50 });
    expect(listed.find((row) => row.workoutId === late.id)?.sameTimeSessionId).toBe(overdue.id);
    await finalizeExpiredPendingMatchWaits(new Date(now.getTime() + 61_000));
    const matchOf = (id: number) => prisma.strengthDiarySession.findUniqueOrThrow({
      where: { id }, select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
    });
    await expect(matchOf(overdue.id)).resolves.toEqual({ matchStatus: "MATCHED", matchMethod: "AUTO", matchedWorkoutId: late.id });

    // Same time but only half as long: the program asks instead of deciding.
    await prisma.strengthDiarySession.update({
      where: { id: recent.id }, data: { matchStatus: "UNMATCHED", matchMethod: "AUTO", matchedAt: now },
    });
    await workoutOf(new Date(recentEnd.getTime() - 25 * 60_000), recentEnd, "late-watch-2");
    await finalizeExpiredPendingMatchWaits(new Date(now.getTime() + 122_000));
    await expect(matchOf(recent.id)).resolves.toEqual({ matchStatus: "AMBIGUOUS", matchMethod: null, matchedWorkoutId: null });
  }, 30_000);
});
