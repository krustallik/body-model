import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addCalendarDays, latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";
import { PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE } from "@/modules/model-episodes/physiology-v7-persistence.repository";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const authSecret = "m1-next-tab-close-isolated-test-secret";
const userId = randomUUID();
const email = `m1-next-tab-close-${userId}@example.invalid`;
const password = `Isolated-${userId}-password`;
const authOrigin = "http://127.0.0.1";
let profileId: number | null = null;
let browser: Browser | null = null;
let nextServer: ChildProcess | null = null;
let nextOutput = "";
let origin: string | null = null;
let authCookies: string[] = [];

function reservePort(): Promise<number> {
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
      server.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

async function waitForNextReady(server: ChildProcess, target: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Next.js exited before ready (${server.exitCode}): ${nextOutput}`);
    try {
      const response = await fetch(`${target}/api/forecast/action`, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 401) return;
      lastError = `unexpected HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Next.js did not become ready (${lastError}): ${nextOutput}`);
}

async function waitForNextRouteToBlockOnProfileLock(expectedProfileId: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const waiting = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count
      FROM pg_locks AS locks
      JOIN pg_stat_activity AS activity ON activity.pid = locks.pid
      WHERE locks.locktype = 'advisory'
        AND locks.granted = false
        AND locks.classid = CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS oid)
        AND locks.objid = CAST(${expectedProfileId} AS oid)
        AND locks.objsubid = 2
        AND activity.application_name = 'bodycast_m1_next_route'
    `;
    if (Number(waiting[0]?.count ?? BigInt(0)) > 0) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error("Next.js route did not reach the blocked durable enqueue transaction");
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

async function attemptCleanup(
  errors: unknown[],
  description: string,
  cleanup: () => Promise<unknown>,
): Promise<void> {
  try {
    await cleanup();
  } catch (error) {
    errors.push(new Error(`Cleanup failed: ${description}`, { cause: error }));
  }
}

describe.sequential("Next.js requests after real Chromium tabs close", () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (!identity[0]?.databaseName.endsWith("_test") || !identity[0]?.databaseUser) {
      throw new Error("M1 browser integration requires a loopback *_test PostgreSQL database");
    }

    process.env.IOS_SHORTCUT_API_KEY = "m1-isolated-test-only-shortcut-key";
    process.env.BETTER_AUTH_SECRET = authSecret;
    process.env.BETTER_AUTH_URL = authOrigin;
    process.env.AUTH_TRUSTED_ORIGINS = authOrigin;
    process.env.AUTH_TRUSTED_PROXIES = "127.0.0.1/32";

    const { hashPassword } = await import("better-auth/crypto");
    await prisma.user.create({
      data: {
        id: userId,
        name: "Synthetic M1 browser test",
        email,
        emailVerified: true,
        accounts: {
          create: {
            id: randomUUID(),
            accountId: userId,
            providerId: "credential",
            password: await hashPassword(password),
          },
        },
      },
    });
    const profile = await prisma.profile.create({
      data: {
        userId,
        sex: "male",
        dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
        heightCm: 180,
      },
      select: { id: true },
    });
    profileId = profile.id;

    const date = latestCompletedLocalDate(new Date(), DEFAULT_TIME_ZONE);
    const bodyFatStart = addCalendarDays(date, -6);
    await prisma.dailyHealthData.createMany({
      data: Array.from({ length: 100 }, (_, index) => {
        const rowDate = addCalendarDays(date, index - 99);
        return {
          profileId: profile.id,
          date: rowDate,
          weightKg: 80 + [0, 0.05, -0.04, 0.02][index % 4]!,
          bodyFatPercent: rowDate >= bodyFatStart ? 20 + [0, 0.2, -0.1][index % 3]! : null,
          caloriesKcal: 2_450 + [0, 50, -50][index % 3]!,
          proteinG: 150,
          fatG: 75,
          carbsG: 240 + [0, 10, -10][index % 3]!,
          steps: 8_000,
          averageWalkingSpeedKmh: 5,
          walkingDistanceKm: 5,
          strengthTrainingMinutes: 30,
          workoutFeedObserved: true,
          rawPayload: { source: "synthetic-m1-next-tab-close-test" },
        };
      }),
    });
    const { initializeNewModelEpisode } = await import("@/modules/model-episodes/model-episode.service");
    await initializeNewModelEpisode({ profileId, startDate: date, timezone: DEFAULT_TIME_ZONE });

    const { auth } = await import("@/lib/auth");
    const signedIn = await auth.api.signInEmail({
      headers: new Headers({ origin: authOrigin, "x-forwarded-for": "192.0.2.194" }),
      body: { email, password },
      asResponse: true,
    });
    if (!signedIn.ok) throw new Error(`Synthetic test user could not sign in (${signedIn.status})`);
    const setCookie = signedIn.headers.getSetCookie?.() ?? [];
    authCookies = setCookie.map((value) => value.split(";")[0]!).filter(Boolean);
    if (authCookies.length === 0) throw new Error("Better Auth did not issue a session cookie for the synthetic user");

    const port = await reservePort();
    origin = `http://127.0.0.1:${port}`;
    const nextDatabaseUrl = new URL(databaseUrl);
    nextDatabaseUrl.searchParams.set("application_name", "bodycast_m1_next_route");
    const nextPath = resolve(process.cwd(), "node_modules/next/dist/bin/next");
    nextServer = spawn(process.execPath, [nextPath, "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "development",
        DATABASE_URL: nextDatabaseUrl.toString(),
        IOS_SHORTCUT_API_KEY: "m1-isolated-test-only-shortcut-key",
        BETTER_AUTH_SECRET: authSecret,
        BETTER_AUTH_URL: origin,
        AUTH_TRUSTED_ORIGINS: origin,
        AUTH_TRUSTED_PROXIES: "127.0.0.1/32",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    nextServer.stdout?.setEncoding("utf8").on("data", (chunk: string) => { nextOutput = `${nextOutput}${chunk}`.slice(-8_000); });
    nextServer.stderr?.setEncoding("utf8").on("data", (chunk: string) => { nextOutput = `${nextOutput}${chunk}`.slice(-8_000); });
    await waitForNextReady(nextServer, origin);
    browser = await chromium.launch({ headless: true });
  }, 150_000);

  afterAll(async () => {
    const cleanupErrors: unknown[] = [];
    try {
      await attemptCleanup(cleanupErrors, "stop Next.js server", stopNextServer);
      await attemptCleanup(cleanupErrors, "close Chromium browser", async () => browser?.close());
      if (profileId !== null) {
        const cleanupProfileId = profileId;
        await attemptCleanup(cleanupErrors, "delete training source changes", async () => prisma.trainingSourceChange.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete training refresh jobs", async () => prisma.trainingRefreshJob.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete V7 daily results", async () => prisma.physiologyV7DailyResult.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete V7 shadow diagnostics", async () => prisma.physiologyV7ShadowDiagnostic.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete fat-weight shadow results", async () => prisma.fatWeightShadowV1Result.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete fat-weight uncertainty shadows", async () => prisma.experimentalFatWeightUncertaintyShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete glycogen repletion shadows", async () => prisma.experimentalGlycogenRepletionShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete glycogen water shadows", async () => prisma.experimentalGlycogenAssociatedWaterShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete glycogen state shadows", async () => prisma.experimentalGlycogenStateShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete skeletal muscle shadows", async () => prisma.experimentalSkeletalMuscleDeltaShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete cessation detraining shadows", async () => prisma.experimentalCessationDetrainingShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete local hypertrophy shadows", async () => prisma.experimentalLocalHypertrophyResponseShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete FFM retention shadows", async () => prisma.experimentalFfmRetentionShadow.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete unified physiology state", async () => prisma.unifiedExperimentalPhysiologyState.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete unified physiology v2 state", async () => prisma.unifiedExperimentalPhysiologyStateV2.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete model episodes", async () => prisma.modelEpisode.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete synthetic daily health rows", async () => prisma.dailyHealthData.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete V7 lifecycle", async () => prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup(cleanupErrors, "delete synthetic profile", async () => prisma.profile.delete({ where: { id: cleanupProfileId } }));
      }
      await attemptCleanup(cleanupErrors, "delete synthetic user", async () => prisma.user.deleteMany({ where: { id: userId } }));
    } finally {
      await attemptCleanup(cleanupErrors, "disconnect Prisma", () => prisma.$disconnect());
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, "Next.js/Chromium integration teardown did not fully clean up");
    }
  });

  it("commits and completes the requested generation after Chromium closes the requesting page", async () => {
    if (!origin || !browser || profileId === null) throw new Error("E2E fixture was not initialized");
    let releaseProfileLock!: () => void;
    let markProfileLockHeld!: () => void;
    const profileLockReleased = new Promise<void>((resolveRelease) => { releaseProfileLock = resolveRelease; });
    const profileLockHeld = new Promise<void>((resolveHeld) => { markProfileLockHeld = resolveHeld; });
    const lockTask = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS integer),
          CAST(${profileId} AS integer)
        ) IS NULL AS locked
      `;
      markProfileLockHeld();
      await profileLockReleased;
    }, { maxWait: 10_000, timeout: 90_000 });
    await profileLockHeld;

    const page = await browser.newPage();
    try {
      const context = page.context();
      await context.addCookies(authCookies.map((cookie) => {
        const separator = cookie.indexOf("=");
        return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin!, httpOnly: true, sameSite: "Lax" as const };
      }));
      await page.goto(origin);
      let requestStarted = false;
      page.on("request", (request) => {
        if (request.url() === `${origin}/api/forecast/action`) requestStarted = true;
      });
      await page.evaluate(() => {
        void fetch("/api/forecast/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "recalculate" }),
        }).catch(() => undefined);
      });
      await waitForNextRouteToBlockOnProfileLock(profileId);
      expect(requestStarted).toBe(true);
      await page.close();
      expect(page.isClosed()).toBe(true);
      await waitForNextRouteToBlockOnProfileLock(profileId);
    } finally {
      releaseProfileLock();
      await lockTask;
      if (!page.isClosed()) await page.close();
    }

    let queued = await prisma.trainingRefreshJob.findUnique({ where: { profileId } });
    const queueDeadline = Date.now() + 10_000;
    while (!queued && Date.now() < queueDeadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      queued = await prisma.trainingRefreshJob.findUnique({ where: { profileId } });
    }
    if (!queued) {
      const recentRouteActivity = await prisma.$queryRaw<Array<{ state: string; waitEvent: string | null; query: string }>>`
        SELECT state, wait_event AS "waitEvent", query
        FROM pg_stat_activity
        WHERE application_name = 'bodycast_m1_next_route' AND pid <> pg_backend_pid()
        ORDER BY query_start DESC LIMIT 5
      `;
      throw new Error(`Next.js dispatched the request but no durable generation committed. Activity=${JSON.stringify(recentRouteActivity)}; server=${nextOutput}`);
    }
    expect(queued).toMatchObject({ requestedGeneration: 1, completedGeneration: 0, manualRecalculationGeneration: 1 });

    const { processNextTrainingRefreshJob } = await import("@/modules/training/training-refresh-worker");
    expect(await processNextTrainingRefreshJob()).toBe(true);
    const completed = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
    expect(completed.completedGeneration).toBe(queued.requestedGeneration);
    expect(completed.manualRecalculationGeneration).toBe(queued.requestedGeneration);
  }, 180_000);

  it("keeps an empty live session after tab close until the next lazy-expiry request", async () => {
    if (!origin || !browser || profileId === null) throw new Error("E2E fixture was not initialized");
    const fixtureProfileId = profileId;

    const catalogStableKey = `t2_browser_expiry_${userId.replaceAll("-", "")}`;
    const programName = "Synthetic empty-session expiry program";
    let programId: number | null = null;
    let startingPage: Page | null = null;
    let nextPage: Page | null = null;
    let sessionId: number | null = null;
    let testError: unknown;
    const sessionLifecycleWrites: string[] = [];

    const cookieOptions = authCookies.map((cookie) => {
      const separator = cookie.indexOf("=");
      return {
        name: cookie.slice(0, separator),
        value: cookie.slice(separator + 1),
        url: origin!,
        httpOnly: true,
        sameSite: "Lax" as const,
      };
    });

    try {
      const { TrainingService } = await import("@/modules/training/training.service");
      const service = new TrainingService(prisma);
      const catalog = await prisma.exerciseCatalog.create({
        data: {
          profileId: fixtureProfileId,
          name: "Synthetic empty-session expiry exercise",
          stableKey: catalogStableKey,
        },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: programName,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, fixtureProfileId);
      programId = program.id;

      startingPage = await browser.newPage();
      await startingPage.context().addCookies(cookieOptions);
      await startingPage.goto(origin);
      const started = await startingPage.evaluate(async (programId) => {
        const response = await fetch("/api/v1/training/sessions/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ programId, timeZone: "UTC" }),
        });
        return { status: response.status, body: await response.json() as { session?: { id: number } } };
      }, program.id);
      expect(started.status).toBe(201);
      sessionId = started.body.session?.id ?? null;
      expect(sessionId).toEqual(expect.any(Number));

      const beforeClose = await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: sessionId! },
        select: {
          profileId: true,
          status: true,
          entryMode: true,
          webStartedAt: true,
          exercises: { select: { sets: { select: { id: true } } } },
        },
      });
      expect(beforeClose).toMatchObject({
        profileId: fixtureProfileId,
        status: "ACTIVE",
        entryMode: "LIVE",
        webStartedAt: expect.any(Date),
        exercises: [{ sets: [] }],
      });

      const sessionPageResponse = await startingPage.goto(`${origin}/training/sessions/${sessionId}`);
      if (!sessionPageResponse || !sessionPageResponse.ok()) {
        throw new Error(`Session page navigation failed (${sessionPageResponse?.status() ?? "no response"}): ${nextOutput}`);
      }
      await startingPage.locator("h1").first().waitFor({ timeout: 30_000 }).catch(async (error: unknown) => {
        const pageText = await startingPage!.locator("body").innerText().catch(() => "<body unavailable>");
        throw new Error(`Session page did not mount its header; URL=${startingPage!.url()} body=${pageText} Next=${nextOutput}`, { cause: error });
      });
      expect(await startingPage.locator("h1").first().innerText())
        .toContain("Synthetic empty-session expiry exercise");
      expect(new URL(startingPage.url()).pathname).toBe(`/training/sessions/${sessionId}`);
      startingPage.on("request", (request) => {
        const requestPath = new URL(request.url()).pathname;
        if (
          request.method() !== "GET"
          && requestPath.startsWith(`/api/v1/training/sessions/${sessionId}`)
        ) {
          sessionLifecycleWrites.push(`${request.method()} ${requestPath}`);
        }
      });

      await startingPage.close({ runBeforeUnload: true });
      expect(startingPage.isClosed()).toBe(true);
      expect(sessionLifecycleWrites).toEqual([]);

      // Age the persisted server timestamp instead of waiting 30 minutes. Since
      // the browser is closed, no browser timer can clean this row up; lazy
      // expiry must wait for the next ordinary authenticated session request.
      await prisma.strengthDiarySession.update({
        where: { id: sessionId! },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });
      expect(await prisma.strengthDiarySession.findUnique({
        where: { id: sessionId! },
        select: { status: true },
      })).toEqual({ status: "ACTIVE" });

      nextPage = await browser.newPage();
      try {
        await nextPage.context().addCookies(cookieOptions);
        const response = await nextPage.goto(`${origin}/api/v1/training/sessions/${sessionId}`);
        expect(response?.status()).toBe(404);
        await expect(prisma.strengthDiarySession.findUnique({
          where: { id: sessionId! },
          select: { id: true },
        })).resolves.toBeNull();
        expect(await prisma.strengthSessionExercise.count({ where: { sessionId: sessionId! } })).toBe(0);
      } finally {
        await nextPage.close();
        nextPage = null;
      }
    } catch (error) {
      testError = error;
    }

    const cleanupErrors: unknown[] = [];
    await attemptCleanup(cleanupErrors, "close lazy-expiry second page", async () => {
      if (nextPage && !nextPage.isClosed()) await nextPage.close();
    });
    await attemptCleanup(cleanupErrors, "close lazy-expiry starting page", async () => {
      if (startingPage && !startingPage.isClosed()) await startingPage.close();
    });

    let cleanupProgramId = programId;
    if (cleanupProgramId === null) {
      try {
        cleanupProgramId = (await prisma.trainingProgram.findFirst({
          where: { profileId: fixtureProfileId, name: programName },
          select: { id: true },
        }))?.id ?? null;
      } catch (error) {
        cleanupErrors.push(new Error("Cleanup failed: find partially created synthetic program", { cause: error }));
      }
    }
    if (cleanupProgramId !== null) {
      await attemptCleanup(cleanupErrors, "delete lazy-expiry sessions", async () => prisma.strengthDiarySession.deleteMany({
        where: { profileId: fixtureProfileId, programId: cleanupProgramId! },
      }));
    } else if (sessionId !== null) {
      await attemptCleanup(cleanupErrors, "delete lazy-expiry session", async () => prisma.strengthDiarySession.deleteMany({
        where: { id: sessionId!, profileId: fixtureProfileId },
      }));
    }
    await attemptCleanup(cleanupErrors, "delete synthetic training program", async () => prisma.trainingProgram.deleteMany({
      where: { profileId: fixtureProfileId, name: programName },
    }));
    await attemptCleanup(cleanupErrors, "delete synthetic exercise catalog row", async () => prisma.exerciseCatalog.deleteMany({
      where: { profileId: fixtureProfileId, stableKey: catalogStableKey },
    }));

    if (cleanupErrors.length > 0) {
      if (testError !== undefined) cleanupErrors.unshift(new Error("T2 browser acceptance test failed", { cause: testError }));
      throw new AggregateError(cleanupErrors, "T2 browser acceptance test or teardown failed");
    }
    if (testError !== undefined) throw testError;
  }, 90_000);
});
