import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const authSecret = "t3-no-sync-next-route-isolated-test-secret";
const ownerUserId = randomUUID();
const otherUserId = randomUUID();
const ownerEmail = `t3-no-sync-owner-${ownerUserId}@example.invalid`;
const otherEmail = `t3-no-sync-other-${otherUserId}@example.invalid`;
const password = "Isolated-T3-no-sync-password";
let ownerProfileId: number | null = null;
let otherProfileId: number | null = null;
let programId: number | null = null;
let sessionId: number | null = null;
let workoutId: number | null = null;
let dailyHealthDataId: number | null = null;
let nextServer: ChildProcess | null = null;
let nextOutput = "";
let origin: string | null = null;
let ownerCookie = "";
let otherCookie = "";
let databaseIdentityVerified = false;
const previousEnvironment = new Map<string, string | undefined>();

function setTestEnvironment(name: string, value: string): void {
  if (!previousEnvironment.has(name))
    previousEnvironment.set(name, process.env[name]);
  process.env[name] = value;
}

async function reservePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not reserve a local Next.js port"));
        return;
      }
      const port = address.port;
      server.close((error) => (error ? reject(error) : resolvePort(port)));
    });
  });
}

async function waitForNextReady(
  server: ChildProcess,
  target: string,
): Promise<void> {
  const deadline = Date.now() + 120_000;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(
        `Next.js exited before ready (${server.exitCode}): ${nextOutput}`,
      );
    try {
      const response = await fetch(
        `${target}/api/v1/training/sessions/1/match`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: target },
          body: JSON.stringify({ workoutId: null }),
          signal: AbortSignal.timeout(2_000),
        },
      );
      if (response.status === 401) return;
      lastError = `unexpected HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Next.js did not become ready (${lastError}): ${nextOutput}`);
}

async function stopNextServer(): Promise<void> {
  if (!nextServer || nextServer.exitCode !== null) return;
  const server = nextServer;
  await new Promise<void>((resolveStop) => {
    const timeout = setTimeout(() => {
      server.kill("SIGKILL");
      resolveStop();
    }, 10_000);
    server.once("close", () => {
      clearTimeout(timeout);
      resolveStop();
    });
    server.kill("SIGTERM");
  });
}

function cookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  const values = cookies.map((cookie) => cookie.split(";")[0]!).filter(Boolean);
  if (values.length === 0)
    throw new Error("Better Auth did not issue a session cookie");
  return values.join("; ");
}

describe.sequential(
  "T3 authenticated no-sync decision through the Next route",
  () => {
    beforeAll(async () => {
      await prisma.$connect();
      const identity = await prisma.$queryRaw<
        Array<{ databaseName: string; databaseUser: string }>
      >`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
      if (
        !identity[0]?.databaseName.endsWith("_test") ||
        !identity[0]?.databaseUser
      ) {
        throw new Error(
          "T3 Next route integration requires a loopback *_test PostgreSQL database",
        );
      }
      databaseIdentityVerified = true;

      setTestEnvironment("NODE_ENV", "test");
      setTestEnvironment("BETTER_AUTH_SECRET", authSecret);
      setTestEnvironment("AUTH_TRUSTED_PROXIES", "127.0.0.1/32");
      setTestEnvironment(
        "IOS_SHORTCUT_API_KEY",
        "t3-isolated-test-only-shortcut-key",
      );

      const { hashPassword } = await import("better-auth/crypto");
      await prisma.user.create({
        data: {
          id: ownerUserId,
          name: "Synthetic T3 no-sync owner",
          email: ownerEmail,
          emailVerified: true,
          accounts: {
            create: {
              id: randomUUID(),
              accountId: ownerUserId,
              providerId: "credential",
              password: await hashPassword(password),
            },
          },
        },
      });
      await prisma.user.create({
        data: {
          id: otherUserId,
          name: "Synthetic T3 no-sync other user",
          email: otherEmail,
          emailVerified: true,
          accounts: {
            create: {
              id: randomUUID(),
              accountId: otherUserId,
              providerId: "credential",
              password: await hashPassword(password),
            },
          },
        },
      });
      const ownerProfile = await prisma.profile.create({
        data: {
          userId: ownerUserId,
          sex: "male",
          dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
          heightCm: 180,
        },
        select: { id: true },
      });
      ownerProfileId = ownerProfile.id;
      const otherProfile = await prisma.profile.create({
        data: {
          userId: otherUserId,
          sex: "female",
          dateOfBirth: new Date("1992-06-11T00:00:00.000Z"),
          heightCm: 168,
        },
        select: { id: true },
      });
      otherProfileId = otherProfile.id;

      const { TrainingService } =
        await import("@/modules/training/training.service");
      const service = new TrainingService(prisma);
      const exercise = await prisma.exerciseCatalog.create({
        data: {
          profileId: ownerProfile.id,
          name: "Synthetic no-sync exercise",
          stableKey: `t3_no_sync_${ownerUserId.replaceAll("-", "")}`,
        },
        select: { id: true },
      });
      const program = await service.createProgram(
        {
          name: "Synthetic no-sync route test",
          exercises: [
            {
              catalogId: exercise.id,
              plannedSets: 1,
              resistanceType: "EXTERNAL_WEIGHT",
            },
          ],
        },
        ownerProfile.id,
      );
      programId = program.id;
      const session = await service.startSession(
        program.id,
        ownerProfile.id,
        "UTC",
      );
      sessionId = session.id;
      await service.createSet(
        session.id,
        session.exercises[0]!.id,
        { reps: 8, weightKg: 20 },
        ownerProfile.id,
      );
      const finished = await service.finishSession(session.id, ownerProfile.id);
      if (finished?.matchStatus !== "PENDING")
        throw new Error(
          "Synthetic completed session did not start in PENDING match state",
        );

      const port = await reservePort();
      origin = `http://127.0.0.1:${port}`;
      const nextDatabaseUrl = new URL(databaseUrl);
      nextDatabaseUrl.searchParams.set(
        "application_name",
        "bodycast_t3_no_sync_next_route",
      );
      const nextPath = resolve(
        process.cwd(),
        "node_modules/next/dist/bin/next",
      );
      nextServer = spawn(
        process.execPath,
        [nextPath, "dev", "--hostname", "127.0.0.1", "--port", String(port)],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "development",
            DATABASE_URL: nextDatabaseUrl.toString(),
            IOS_SHORTCUT_API_KEY: "t3-isolated-test-only-shortcut-key",
            LEGACY_IOS_SHORTCUT_ENABLED: "true",
            AUTH_PROFILE_ONE_OWNER_EMAIL: ownerEmail,
            BETTER_AUTH_SECRET: authSecret,
            BETTER_AUTH_URL: origin,
            AUTH_TRUSTED_ORIGINS: origin,
            AUTH_TRUSTED_PROXIES: "127.0.0.1/32",
            NEXT_TELEMETRY_DISABLED: "1",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      nextServer.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        nextOutput = `${nextOutput}${chunk}`.slice(-8_000);
      });
      nextServer.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        nextOutput = `${nextOutput}${chunk}`.slice(-8_000);
      });
      await waitForNextReady(nextServer, origin);

      const serverOrigin = origin;
      if (!serverOrigin) throw new Error("Next.js origin was not initialized");
      setTestEnvironment("BETTER_AUTH_URL", serverOrigin);
      setTestEnvironment("AUTH_TRUSTED_ORIGINS", serverOrigin);
      const { auth } = await import("@/lib/auth");
      const signIn = async (email: string): Promise<string> => {
        const response = await auth.api.signInEmail({
          headers: new Headers({
            origin: serverOrigin,
            "x-forwarded-for": "192.0.2.194",
          }),
          body: { email, password },
          asResponse: true,
        });
        if (!response.ok)
          throw new Error(
            `Synthetic T3 user could not sign in (${response.status})`,
          );
        return cookieHeader(response);
      };
      ownerCookie = await signIn(ownerEmail);
      otherCookie = await signIn(otherEmail);
    }, 180_000);

    afterAll(async () => {
      await stopNextServer();
      try {
        if (databaseIdentityVerified && ownerProfileId !== null) {
          await prisma.trainingSetCreateOperation.deleteMany({
            where: { profileId: ownerProfileId },
          });
          if (sessionId !== null)
            await prisma.strengthDiarySession.deleteMany({
              where: { profileId: ownerProfileId, id: sessionId },
            });
          if (workoutId !== null)
            await prisma.workout.deleteMany({
              where: { profileId: ownerProfileId, id: workoutId },
            });
          if (dailyHealthDataId !== null) {
            const syncedDay = await prisma.dailyHealthData.findUnique({
              where: { id: dailyHealthDataId },
              select: { date: true },
            });
            if (syncedDay) {
              await prisma.healthSyncSnapshot.deleteMany({
                where: { profileId: ownerProfileId, date: syncedDay.date },
              });
              await prisma.healthMetricSample.deleteMany({
                where: { profileId: ownerProfileId, date: syncedDay.date },
              });
              await prisma.heartRateSample.deleteMany({
                where: { profileId: ownerProfileId, date: syncedDay.date },
              });
              await prisma.restingHeartRateSample.deleteMany({
                where: { profileId: ownerProfileId, date: syncedDay.date },
              });
            }
            await prisma.healthSyncSnapshot.updateMany({
              where: { profileId: ownerProfileId, dailyHealthDataId },
              data: { dailyHealthDataId: null },
            });
            await prisma.healthMetricSample.updateMany({
              where: { profileId: ownerProfileId, dailyHealthDataId },
              data: { dailyHealthDataId: null },
            });
            await prisma.heartRateSample.updateMany({
              where: { profileId: ownerProfileId, dailyHealthDataId },
              data: { dailyHealthDataId: null },
            });
            await prisma.restingHeartRateSample.updateMany({
              where: { profileId: ownerProfileId, dailyHealthDataId },
              data: { dailyHealthDataId: null },
            });
            await prisma.dailyHealthData.deleteMany({
              where: { profileId: ownerProfileId, id: dailyHealthDataId },
            });
          }
          if (programId !== null)
            await prisma.trainingProgram.deleteMany({
              where: { profileId: ownerProfileId, id: programId },
            });
          await prisma.exerciseCatalog.deleteMany({
            where: { profileId: ownerProfileId },
          });
          await prisma.trainingSourceChange.deleteMany({
            where: { profileId: ownerProfileId },
          });
          await prisma.trainingRefreshJob.deleteMany({
            where: { profileId: ownerProfileId },
          });
          await prisma.physiologyV7Lifecycle.deleteMany({
            where: { profileId: ownerProfileId },
          });
        }
        if (databaseIdentityVerified && ownerProfileId !== null)
          await prisma.profile.deleteMany({ where: { id: ownerProfileId } });
        if (databaseIdentityVerified && otherProfileId !== null)
          await prisma.profile.deleteMany({ where: { id: otherProfileId } });
        if (databaseIdentityVerified)
          await prisma.user.deleteMany({
            where: { id: { in: [ownerUserId, otherUserId] } },
          });
      } finally {
        for (const [name, value] of previousEnvironment) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await prisma.$disconnect();
      }
    }, 30_000);

    it("persists only the authenticated user's explicit no-sync decision and keeps late workouts review-only", async () => {
      if (
        !origin ||
        ownerProfileId === null ||
        otherProfileId === null ||
        sessionId === null
      ) {
        throw new Error("T3 route fixture was not initialized");
      }
      const routeOrigin = origin;

      const responseFor = (cookie: string, workoutId: number | null) =>
        fetch(`${routeOrigin}/api/v1/training/sessions/${sessionId}/match`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: routeOrigin,
            cookie,
          },
          body: JSON.stringify({ workoutId }),
        });

      const forbidden = await responseFor(otherCookie, null);
      expect(forbidden.status).toBe(404);
      await expect(forbidden.json()).resolves.toEqual({
        error: "session_not_found",
      });

      const noSyncResponse = await responseFor(ownerCookie, null);
      expect(noSyncResponse.status).toBe(200);
      const noSyncBody = (await noSyncResponse.json()) as {
        session?: {
          id: number;
          matchStatus: string;
          matchMethod: string | null;
          matchedWorkoutId: number | null;
        };
      };
      expect(noSyncBody.session).toMatchObject({
        id: sessionId,
        matchStatus: "UNMATCHED",
        matchMethod: "MANUAL",
        matchedWorkoutId: null,
      });

      const persistedNoSync =
        await prisma.strengthDiarySession.findUniqueOrThrow({
          where: { id: sessionId },
          select: {
            profileId: true,
            matchStatus: true,
            matchMethod: true,
            matchedWorkoutId: true,
          },
        });
      expect(persistedNoSync).toEqual({
        profileId: ownerProfileId,
        matchStatus: "UNMATCHED",
        matchMethod: "MANUAL",
        matchedWorkoutId: null,
      });

      const date = "2045-06-17";
      const startAt = new Date(`${date}T10:00:00.000Z`);
      await prisma.strengthDiarySession.update({
        where: { id: sessionId },
        data: {
          webStartedAt: startAt,
          webEndedAt: new Date(`${date}T11:00:00.000Z`),
          effectiveAccountingAt: startAt,
        },
      });
      const lateGarminResponse = await fetch(
        `${routeOrigin}/api/v1/health/sync`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": "t3-isolated-test-only-shortcut-key",
            "x-forwarded-for": "192.0.2.195",
          },
          body: JSON.stringify({
            timezone: "UTC",
            days: [
              {
                date,
                workouts: [
                  {
                    externalId: "t3-no-sync-late-garmin-route-test",
                    type: "Traditional Strength Training",
                    startAt: `${date}T10:05:00.000Z`,
                    endAt: `${date}T10:55:00.000Z`,
                    durationMinutes: 50,
                    activeEnergyKcal: 280,
                  },
                ],
              },
            ],
          }),
        },
      );
      expect(lateGarminResponse.status).toBe(200);
      await expect(lateGarminResponse.json()).resolves.toMatchObject({
        created: 1,
        updated: 0,
      });
      const ingestedDay = await prisma.dailyHealthData.findUniqueOrThrow({
        where: {
          profileId_date: { profileId: ownerProfileId, date },
        },
        select: { id: true },
      });
      dailyHealthDataId = ingestedDay.id;
      const lateGarmin = await prisma.workout.findFirstOrThrow({
        where: {
          profileId: ownerProfileId,
          externalId: "t3-no-sync-late-garmin-route-test",
        },
        select: { id: true, sourceIdentity: true, activeEnergyKcal: true },
      });
      workoutId = lateGarmin.id;
      expect(lateGarmin).toMatchObject({
        sourceIdentity: "ext:t3-no-sync-late-garmin-route-test",
        activeEnergyKcal: 280,
      });
      const afterLateWorkout =
        await prisma.strengthDiarySession.findUniqueOrThrow({
          where: { id: sessionId },
          select: {
            matchStatus: true,
            matchMethod: true,
            matchedWorkoutId: true,
          },
        });
      expect(afterLateWorkout).toEqual({
        matchStatus: "UNMATCHED",
        matchMethod: "MANUAL",
        matchedWorkoutId: null,
      });
      const reviewCandidates = await fetch(
        `${routeOrigin}/api/v1/training/sessions/${sessionId}/match-candidates`,
        { headers: { cookie: ownerCookie } },
      );
      expect(reviewCandidates.status).toBe(200);
      await expect(reviewCandidates.json()).resolves.toEqual({
        candidates: [
          expect.objectContaining({ id: lateGarmin.id, alreadyMatched: false }),
        ],
      });
    }, 30_000);
  },
);
