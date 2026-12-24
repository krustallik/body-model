import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { TrainingRepository } from "@/modules/training/training.repository";
import { TrainingService } from "@/modules/training/training.service";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const userId = randomUUID();
const email = `t3-retrospective-browser-${userId}@example.invalid`;
const password = `Isolated-${userId}-password`;
const exerciseName = `Synthetic T3 exercise ${userId.slice(0, 8)}`;
const authSecret = "t3-manual-retrospective-browser-test-secret";
const previousEnvironment = new Map<string, string | undefined>();

let profileId: number | null = null;
let exerciseId: number | null = null;
let programId: number | null = null;
let programVersionId: number | null = null;
let ownerCookie = "";
let databaseIdentityVerified = false;
const syntheticWorkoutIds: number[] = [];
const syntheticHealthDayIds: number[] = [];
let browser: Browser | null = null;
let nextServer: ChildProcess | null = null;
let nextOutput = "";
let origin: string | null = null;

function setTestEnvironment(name: string, value: string): void {
  if (!previousEnvironment.has(name)) previousEnvironment.set(name, process.env[name]);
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
      server.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

async function waitForNextReady(server: ChildProcess, target: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Next.js exited before ready (${server.exitCode}): ${nextOutput}`);
    }
    try {
      const response = await fetch(`${target}/api/v1/training/programs`, {
        signal: AbortSignal.timeout(2_000),
      });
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

function cookiesFromHeader(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  const values = cookies.map((cookie) => cookie.split(";")[0]!).filter(Boolean);
  if (values.length === 0) throw new Error("Better Auth did not issue a session cookie");
  return values.join("; ");
}

async function addOwnerCookie(page: Page): Promise<void> {
  if (!origin || !ownerCookie) throw new Error("Synthetic owner browser session is unavailable");
  await page.context().addCookies(ownerCookie.split("; ").map((cookie) => {
    const separator = cookie.indexOf("=");
    return {
      name: cookie.slice(0, separator),
      value: cookie.slice(separator + 1),
      url: origin!,
      httpOnly: true,
      sameSite: "Lax" as const,
    };
  }));
}

async function createFirstSet(page: Page, mode: "none" | "program", date: string): Promise<number> {
  if (!origin || exerciseId === null) throw new Error("Retrospective browser fixture is unavailable");
  await page.goto(`${origin}/training/manual-retrospective?mode=${mode}&date=${date}`);
  await page.locator('input[type="date"]').waitFor();
  if (mode === "program") {
    await page.locator("select").first().waitFor();
    if (programId === null) throw new Error("Synthetic program fixture is unavailable");
    await page.locator("select").first().selectOption(String(programId));
  }
  await page.getByRole("button", { name: /Далі|Continue/i }).click();
  const exerciseSelect = page.locator("select");
  await exerciseSelect.waitFor();
  await exerciseSelect.selectOption(String(exerciseId));
  expect(await page.getByText(/Відпочинок перед підходом|Rest before set/i).count()).toBe(0);
  const numberInputs = page.locator('input[type="number"]');
  await numberInputs.nth(0).fill("8");
  await numberInputs.nth(1).fill("20");

  const postRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/training/sessions/manual-retrospective")
      && request.method() === "POST");
  await page.getByRole("button", { name: /Зберегти перший підхід|Save first set/i }).click();
  const request = await postRequest;
  expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/i);
  await page.waitForURL(/\/training\/sessions\/\d+\/edit/);
  const sessionId = Number(new URL(page.url()).pathname.match(/\/sessions\/(\d+)\/edit/)?.[1]);
  expect(Number.isInteger(sessionId)).toBe(true);
  return sessionId;
}

describe.sequential("manual retrospective entry through authenticated Chromium and PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (!identity[0]?.databaseName.toLowerCase().endsWith("_test") || !identity[0]?.databaseUser) {
      throw new Error("T3 browser integration requires a loopback *_test PostgreSQL database");
    }
    databaseIdentityVerified = true;

    setTestEnvironment("NODE_ENV", "test");
    setTestEnvironment("BETTER_AUTH_SECRET", authSecret);
    setTestEnvironment("AUTH_TRUSTED_PROXIES", "127.0.0.1/32");

    const { hashPassword } = await import("better-auth/crypto");
    await prisma.user.create({
      data: {
        id: userId,
        name: "Synthetic T3 retrospective browser owner",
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

    const exercise = await prisma.exerciseCatalog.create({
      data: {
        profileId: profile.id,
        name: exerciseName,
        // A registered mapping lets the same isolated owner fixture exercise
        // the real Body Map projection through its authenticated route.
        stableKey: "incline_dumbbell_press_30deg",
      },
      select: { id: true },
    });
    exerciseId = exercise.id;

    const program = await new TrainingService(prisma).createProgram({
      name: `Synthetic T3 program ${userId.slice(0, 8)}`,
      exercises: [{ catalogId: exercise.id, plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT" }],
    }, profile.id);
    programId = program.id;
    const storedProgram = await prisma.trainingProgram.findUnique({
      where: { id: program.id },
      select: { currentVersionId: true },
    });
    programVersionId = storedProgram?.currentVersionId ?? null;
    if (programVersionId === null) throw new Error("Synthetic program has no current version");

    const port = await reservePort();
    origin = `http://127.0.0.1:${port}`;
    const nextDatabaseUrl = new URL(databaseUrl);
    nextDatabaseUrl.searchParams.set("application_name", "bodycast_t3_manual_retro_browser");
    const nextPath = resolve(process.cwd(), "node_modules/next/dist/bin/next");
    nextServer = spawn(process.execPath, [nextPath, "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "development",
        DATABASE_URL: nextDatabaseUrl.toString(),
        BETTER_AUTH_SECRET: authSecret,
        BETTER_AUTH_URL: origin,
        AUTH_TRUSTED_ORIGINS: origin,
        AUTH_TRUSTED_PROXIES: "127.0.0.1/32",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    nextServer.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      nextOutput = `${nextOutput}${chunk}`.slice(-8_000);
    });
    nextServer.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      nextOutput = `${nextOutput}${chunk}`.slice(-8_000);
    });
    await waitForNextReady(nextServer, origin);

    setTestEnvironment("BETTER_AUTH_URL", origin);
    setTestEnvironment("AUTH_TRUSTED_ORIGINS", origin);
    const { auth } = await import("@/lib/auth");
    const signedIn = await auth.api.signInEmail({
      headers: new Headers({ origin, "x-forwarded-for": "192.0.2.194" }),
      body: { email, password },
      asResponse: true,
    });
    if (!signedIn.ok) throw new Error(`Synthetic T3 owner could not sign in (${signedIn.status})`);
    ownerCookie = cookiesFromHeader(signedIn);
    browser = await chromium.launch({ headless: true });
  }, 180_000);

  afterAll(async () => {
    const cleanupErrors: unknown[] = [];
    const attemptCleanup = async (label: string, cleanup: () => Promise<unknown>) => {
      try {
        await cleanup();
      } catch (error) {
        cleanupErrors.push(new Error(`Cleanup failed: ${label}`, { cause: error }));
      }
    };
    await attemptCleanup("stop Next.js", stopNextServer);
    await attemptCleanup("close Chromium", async () => browser?.close());
    try {
      if (databaseIdentityVerified && profileId !== null) {
        const cleanupProfileId = profileId;
        await attemptCleanup("delete training source changes", async () => prisma.trainingSourceChange.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete training refresh jobs", async () => prisma.trainingRefreshJob.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete HealthSync refresh jobs", async () => prisma.healthSyncRefreshJob.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete retrospective sessions", async () => prisma.strengthDiarySession.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete set create operations", async () => prisma.trainingSetCreateOperation.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete synthetic workouts", async () => prisma.workout.deleteMany({ where: { profileId: cleanupProfileId, id: { in: syntheticWorkoutIds } } }));
        await attemptCleanup("delete synthetic health days", async () => prisma.dailyHealthData.deleteMany({ where: { profileId: cleanupProfileId, id: { in: syntheticHealthDayIds } } }));
        await attemptCleanup("delete training programs", async () => prisma.trainingProgram.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete exercise catalog", async () => prisma.exerciseCatalog.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete synthetic physiology lifecycle", async () => prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: cleanupProfileId } }));
        await attemptCleanup("delete synthetic profile", async () => prisma.profile.deleteMany({ where: { id: cleanupProfileId } }));
      }
      if (databaseIdentityVerified) {
        await attemptCleanup("delete synthetic auth sessions", async () => prisma.session.deleteMany({ where: { userId } }));
        await attemptCleanup("delete synthetic auth accounts", async () => prisma.account.deleteMany({ where: { userId } }));
        await attemptCleanup("delete synthetic user", async () => prisma.user.deleteMany({ where: { id: userId } }));
      }
    } finally {
      for (const [name, value] of previousEnvironment) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await attemptCleanup("disconnect Prisma", () => prisma.$disconnect());
    }
    if (cleanupErrors.length > 0) {
      const details = cleanupErrors.map((error) => {
        const cause = error instanceof Error ? error.cause : undefined;
        return `${error instanceof Error ? error.message : String(error)}: ${cause instanceof Error ? cause.message : String(cause)}`;
      }).join("; ");
      throw new AggregateError(cleanupErrors, `T3 browser integration teardown did not fully clean up (${details})`);
    }
  }, 30_000);

  it("keeps abandoned empty drafts out of History and persists a no-program first set through reload", async () => {
    if (!origin || !browser || profileId === null || exerciseId === null) {
      throw new Error("T3 browser fixture was not initialized");
    }
    // Europe/Bratislava's autumn DST fold; the date-only selection must not become an instant.
    const date = "2026-10-25";
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: DEFAULT_TIME_ZONE });
    await addOwnerCookie(page);
    try {
      await page.goto(`${origin}/training/manual-retrospective?mode=none&date=${date}`);
      await page.locator('input[type="date"]').waitFor();
      expect(await prisma.strengthDiarySession.count({ where: { profileId, entryMode: "MANUAL_RETROSPECTIVE" } })).toBe(0);
      await page.getByRole("link", { name: /Скасувати|Cancel/i }).click();
      await page.waitForURL(/\/history/);
      expect(await prisma.strengthDiarySession.count({ where: { profileId, entryMode: "MANUAL_RETROSPECTIVE" } })).toBe(0);

      const sessionId = await createFirstSet(page, "none", date);
      const session = await prisma.strengthDiarySession.findUnique({
        where: { id: sessionId },
        include: { exercises: { include: { sets: true } } },
      });
      expect(session).toMatchObject({
        profileId,
        entryMode: "MANUAL_RETROSPECTIVE",
        trainingLocalDate: date,
        programId: null,
        programVersionId: null,
        effectiveAccountingAt: null,
        webStartedAt: null,
        webEndedAt: null,
        matchedWorkoutId: null,
      });
      expect(session?.exercises).toHaveLength(1);
      expect(session?.exercises[0]).toMatchObject({
        sourceExerciseCatalogId: exerciseId,
        snapshotExerciseName: exerciseName,
        plannedSets: 0,
      });
      expect(session?.exercises[0]?.sets).toHaveLength(1);
      expect(session?.exercises[0]?.sets[0]).toMatchObject({ reps: 8, completedAt: null });
      expect(session?.exercises[0]?.sets[0]?.weightKg?.toString()).toBe("20");

      await page.reload();
      await page.getByText(exerciseName, { exact: true }).waitFor();
      await page.goto(`${origin}/training?day=${date}`);
      const sessionDetailsLink = page.locator(`a[href^="/training/sessions/${sessionId}?"]`).first();
      await sessionDetailsLink.waitFor({ state: "visible" });
      await sessionDetailsLink.click();
      await page.getByText(new RegExp(`${date}.*дата без часу|${date}.*date only`, "i")).waitFor();
      await page.getByText(exerciseName, { exact: true }).waitFor();
      await page.getByText(/1 підх\.|1 sets|факт 1|logged 1/i).waitFor();
      await page.getByText(/#1 8×20 (кг|kg)/i).waitFor();
      await page.getByText(/час недоступний|time unavailable/i).waitFor();
      await prisma.strengthSet.updateMany({
        where: { sessionExercise: { sessionId } },
        data: { restBeforeSeconds: 90 },
      });
      await page.getByRole("link", { name: /Редагувати|Edit/i }).click();
      await page.waitForURL(new RegExp(`/training/sessions/${sessionId}/edit`));
      await page.getByText(/час недоступний|time unavailable/i).waitFor();

      const oldCreatedAt = new Date(Date.now() - 31 * 60 * 1000);
      await prisma.strengthDiarySession.update({ where: { id: sessionId }, data: { createdAt: oldCreatedAt } });
      expect(await new TrainingRepository(prisma).finishInactiveSessions({ profileId, now: new Date() })).toEqual([]);
      await expect(prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: sessionId },
        select: { status: true, entryMode: true, trainingLocalDate: true },
      })).resolves.toEqual({ status: "COMPLETED", entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: date });

      await page.getByRole("button", { name: /Редагувати підхід 1|Edit set 1/i }).click();
      expect(await page.getByLabel(/Rest before set|Відпочинок перед/i).count()).toBe(0);
      const repsInput = page.getByLabel(/Повтори|Reps/i);
      await repsInput.fill("10");
      expect(await repsInput.inputValue()).toBe("10");
      const updateResponsePromise = page.waitForResponse((response) =>
        response.url().includes(`/api/v1/training/sessions/${sessionId}/sets/`)
          && response.request().method() === "PATCH",
      );
      await page.getByRole("button", { name: /Оновити підхід|Update set/i }).click();
      const updateResponse = await updateResponsePromise;
      expect(updateResponse.status(), await updateResponse.text()).toBe(200);
      expect(JSON.parse(updateResponse.request().postData() ?? "{}")).not.toHaveProperty("restBeforeSeconds");
      await expect.poll(async () => (await prisma.strengthSet.findFirst({
        where: { sessionExercise: { sessionId } },
        orderBy: { setNumber: "asc" },
      }))?.reps).toBe(10);
      const firstSet = await prisma.strengthSet.findFirstOrThrow({
        where: { sessionExercise: { sessionId } },
        orderBy: { setNumber: "asc" },
      });
      expect(firstSet).toMatchObject({ reps: 10, completedAt: null, restBeforeSeconds: 90 });

      await page.getByLabel(/Повтори|Reps/i).fill("6");
      await page.getByLabel(/Вага|Weight/i).fill("22");
      const createResponsePromise = page.waitForResponse((response) =>
        response.url().includes(`/api/v1/training/sessions/${sessionId}/exercises/`)
          && response.url().endsWith("/sets")
          && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: /Додати підхід|Add set/i }).click();
      const createResponse = await createResponsePromise;
      expect(createResponse.status(), await createResponse.text()).toBe(201);
      await expect.poll(() => prisma.strengthSet.count({ where: { sessionExercise: { sessionId } } })).toBe(2);
      const addedSet = await prisma.strengthSet.findFirstOrThrow({
        where: { sessionExercise: { sessionId }, setNumber: 2 },
      });
      expect(addedSet).toMatchObject({ reps: 6, completedAt: null });

      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: /Видалити підхід 2|Delete set 2/i }).click();
      await expect.poll(() => prisma.strengthSet.count({ where: { sessionExercise: { sessionId } } })).toBe(1);
      const afterCrud = await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: sessionId },
        include: { exercises: { include: { sets: true } } },
      });
      expect(afterCrud).toMatchObject({ entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: date });
      expect(afterCrud.exercises.flatMap((exercise) => exercise.sets)).toHaveLength(1);
      expect(afterCrud.exercises.flatMap((exercise) => exercise.sets)[0]).toMatchObject({ reps: 10, completedAt: null });

      const historyNav = await page.goto(`${origin}/history?range=90`);
      expect(historyNav?.status()).toBe(200);
      const historyDaysResponse = await page.request.get(`${origin}/api/v1/days?from=${date}&to=${date}&includeTrainingDays=true`);
      expect(historyDaysResponse.status(), await historyDaysResponse.text()).toBe(200);
      const historyDaysBody = await historyDaysResponse.json() as {
        trainingDays?: Array<{
          date: string;
          eventCount: number;
          durationMinutes: number | null;
          events: Array<{
            diarySessionId: number | null;
            occurrenceAt: string | null;
            durationMinutes: number | null;
            executionStatus: string;
          }>;
        }>;
      };
      const trainingDay = historyDaysBody.trainingDays?.find((entry) => entry.date === date);
      expect(trainingDay).toMatchObject({
        date,
        eventCount: 1,
        durationMinutes: null,
      });
      expect(trainingDay?.events[0]).toMatchObject({
        diarySessionId: sessionId,
        occurrenceAt: null,
        durationMinutes: null,
      });
    } finally {
      await page.close();
    }
  }, 120_000);

  it("preserves the selected program version when the first set creates a retrospective session", async () => {
    if (!origin || !browser || profileId === null || exerciseId === null || programId === null || programVersionId === null) {
      throw new Error("T3 program browser fixture was not initialized");
    }
    const date = latestCompletedLocalDate(new Date(), DEFAULT_TIME_ZONE);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await addOwnerCookie(page);
    try {
      const sessionId = await createFirstSet(page, "program", date);
      const session = await prisma.strengthDiarySession.findUnique({
        where: { id: sessionId },
        include: { exercises: { include: { sets: true } } },
      });
      expect(session).toMatchObject({
        profileId,
        entryMode: "MANUAL_RETROSPECTIVE",
        trainingLocalDate: date,
        programId,
        programVersionId,
        effectiveAccountingAt: null,
        webStartedAt: null,
        webEndedAt: null,
        matchedWorkoutId: null,
      });
      expect(session?.exercises).toHaveLength(1);
      expect(session?.exercises[0]).toMatchObject({
        sourceExerciseCatalogId: exerciseId,
        snapshotExerciseName: exerciseName,
        plannedSets: 3,
      });
      expect(session?.exercises[0]?.sets).toHaveLength(1);
      expect(session?.exercises[0]?.sets[0]).toMatchObject({ reps: 8, completedAt: null });
      expect(session?.exercises[0]?.sets[0]?.weightKg?.toString()).toBe("20");
      await page.reload();
      await page.getByText(exerciseName, { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  }, 120_000);

  it("keeps a LIVE no-sync decision explicit while a late workout remains manually reviewable", async () => {
    if (!origin || !browser || profileId === null || programId === null) {
      throw new Error("T3 no-sync browser fixture was not initialized");
    }
    const training = new TrainingService(prisma);
    const liveSession = await training.startSession(programId, profileId, DEFAULT_TIME_ZONE);
    await training.createSet(
      liveSession.id,
      liveSession.exercises[0]!.id,
      { reps: 8, weightKg: 20 },
      profileId,
    );
    const completed = await training.finishSession(liveSession.id, profileId);
    expect(completed?.matchStatus).toBe("PENDING");

    const startAt = new Date(Date.now() - 60 * 60 * 1000);
    const endAt = new Date(Date.now() - 30 * 60 * 1000);
    await prisma.strengthDiarySession.update({
      where: { id: liveSession.id },
      data: { webStartedAt: startAt, webEndedAt: endAt, effectiveAccountingAt: startAt },
    });

    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await addOwnerCookie(page);
    try {
      await page.goto(`${origin}/training/sessions/${liveSession.id}`);
      await page.getByRole("heading", { name: /Ручне зіставлення|Manual match/i }).waitFor();
      await page.getByRole("button", { name: /Позначити без зіставлення|Mark unmatched/i }).click();
      await page.getByRole("button", { name: /Знову очікувати Garmin|Resume waiting for Garmin/i }).waitFor();
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: liveSession.id },
        select: { profileId: true, matchStatus: true, matchMethod: true, matchedWorkoutId: true },
      })).toEqual({ profileId, matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedWorkoutId: null });

      await page.getByRole("button", { name: /Знову очікувати Garmin|Resume waiting for Garmin/i }).click();
      await page.getByText(/Очікує Garmin|Pending Garmin/i).waitFor();
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: liveSession.id },
        select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
      })).toEqual({ matchStatus: "PENDING", matchMethod: null, matchedWorkoutId: null });

      await page.getByRole("button", { name: /Позначити без зіставлення|Mark unmatched/i }).click();
      await page.getByRole("button", { name: /Знову очікувати Garmin|Resume waiting for Garmin/i }).waitFor();

      const date = startAt.toISOString().slice(0, 10);
      const healthDay = await prisma.dailyHealthData.create({
        data: { profileId, date, rawPayload: Prisma.JsonNull, workoutFeedObserved: true },
        select: { id: true },
      });
      syntheticHealthDayIds.push(healthDay.id);
      const workout = await prisma.workout.create({
        data: {
          profileId,
          dailyHealthDataId: healthDay.id,
          sourceIdentity: `ext:t3-no-sync-browser-${userId}`,
          externalId: `t3-no-sync-browser-${userId}`,
          type: "Traditional Strength Training",
          startAt: new Date(startAt.getTime() + 5 * 60 * 1000),
          endAt: new Date(endAt.getTime() - 5 * 60 * 1000),
        },
        select: { id: true },
      });
      syntheticWorkoutIds.push(workout.id);

      await page.reload();
      const candidate = page.locator("article").filter({ hasText: /Силове тренування|Traditional Strength Training/ });
      await candidate.waitFor({ state: "visible" });
      const matchResponse = page.waitForResponse((response) =>
        response.url().endsWith(`/api/v1/training/sessions/${liveSession.id}/match`)
          && response.request().method() === "POST",
      );
      await candidate.getByRole("button", { name: /Зіставити|Match/i }).click();
      const response = await matchResponse;
      expect(response.status(), await response.text()).toBe(200);
      await page.getByText(/^Зіставлено$|^Matched$/i).waitFor();
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: liveSession.id },
        select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
      })).toEqual({ matchStatus: "MATCHED", matchMethod: "MANUAL", matchedWorkoutId: workout.id });

      const unmatchResponse = page.waitForResponse((response) =>
        response.url().endsWith(`/api/v1/training/sessions/${liveSession.id}/match`)
          && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: /Позначити без зіставлення|Mark unmatched/i }).click();
      const unmatchedResponse = await unmatchResponse;
      expect(unmatchedResponse.status(), await unmatchedResponse.text()).toBe(200);
      await page.getByText(/^Без зіставлення$|^Unmatched$/i).waitFor();
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: liveSession.id },
        select: { matchStatus: true, matchMethod: true, matchedWorkoutId: true },
      })).toEqual({ matchStatus: "UNMATCHED", matchMethod: "MANUAL", matchedWorkoutId: null });
      expect(await prisma.workout.findUniqueOrThrow({
        where: { id: workout.id },
        select: { profileId: true, dailyHealthDataId: true, sourceIdentity: true },
      })).toEqual({
        profileId,
        dailyHealthDataId: healthDay.id,
        sourceIdentity: `ext:t3-no-sync-browser-${userId}`,
      });
    } finally {
      await page.close();
    }
  }, 120_000);

  it("serves timestamp-derived Body Map pace through authenticated Chromium, API, and PostgreSQL", async () => {
    if (!origin || !browser || profileId === null || programId === null) {
      throw new Error("B1 authenticated browser fixture was not initialized");
    }
    const training = new TrainingService(prisma);
    const now = new Date();
    const makeCompletedSession = async (daysAgo: number, intervalsSeconds: readonly [number, number]) => {
      const session = await training.startSession(programId!, profileId!, DEFAULT_TIME_ZONE);
      const exercise = session.exercises[0];
      if (!exercise) throw new Error("B1 synthetic program has no exercise");
      for (let index = 0; index < 3; index += 1) {
        await training.createSet(session.id, exercise.id, {
          reps: 8,
          weightKg: 20,
          rir: 2,
        }, profileId!);
      }
      const completed = await training.finishSession(session.id, profileId!);
      if (!completed) throw new Error("B1 synthetic session was unexpectedly deleted");
      const sessionStart = new Date(now.getTime() - daysAgo * 86_400_000);
      const setRows = await prisma.strengthSet.findMany({
        where: { sessionExercise: { sessionId: session.id } },
        orderBy: { setNumber: "asc" },
        select: { id: true, setNumber: true },
      });
      for (const set of setRows) {
        const offset = set.setNumber === 1 ? 0 : set.setNumber === 2 ? intervalsSeconds[0] : intervalsSeconds[0] + intervalsSeconds[1];
        // Legacy raw rest values are deliberately different from timestamps;
        // the displayed pace must derive only from completedAt observations.
        await prisma.strengthSet.update({
          where: { id: set.id },
          data: {
            completedAt: new Date(sessionStart.getTime() + offset * 1_000),
            restBeforeSeconds: set.setNumber === 2 ? (daysAgo === 9 ? 900 : 15) : null,
          },
        });
      }
      await prisma.strengthDiarySession.update({
        where: { id: session.id },
        data: {
          webStartedAt: sessionStart,
          webEndedAt: new Date(sessionStart.getTime() + (intervalsSeconds[0] + intervalsSeconds[1] + 30) * 1_000),
          effectiveAccountingAt: sessionStart,
        },
      });
      return session.id;
    };

    const olderSessionId = await makeCompletedSession(9, [60, 120]);
    const newerSessionId = await makeCompletedSession(2, [120, 180]);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: DEFAULT_TIME_ZONE });
    await addOwnerCookie(page);
    try {
      const analyticsResponse = page.waitForResponse((response) =>
        response.url().includes("/api/v1/training/body-map/analytics") && response.request().method() === "GET",
      );
      const navigation = await page.goto(`${origin}/body-map`);
      expect(navigation?.status()).toBe(200);
      const response = await analyticsResponse;
      expect(response.status(), await response.text()).toBe(200);
      const v2Body = await response.json() as { stats?: { overview?: { sessionCount?: number } } };
      expect(v2Body.stats?.overview?.sessionCount).toBeGreaterThanOrEqual(2);

      const v1Response = await page.request.get(`${origin}/api/v1/training/body-map/analytics?weeks=4`);
      expect(v1Response.status(), await v1Response.text()).toBe(200);
      const body = await v1Response.json() as { analytics?: {
        groups?: Array<{ groupId: string; exercises: Array<{ stableKey: string; performanceTrend: { paceComparisons?: Array<{
          previousSessionId: number;
          currentSessionId: number;
          previous: { firstHalf: { meanIntervalSeconds: number | null }; secondHalf: { meanIntervalSeconds: number | null } };
          current: { firstHalf: { meanIntervalSeconds: number | null }; secondHalf: { meanIntervalSeconds: number | null } };
        }> } }> }>;
      } };
      const exercise = body.analytics?.groups?.find(({ groupId }) => groupId === "chest")?.exercises
        .find(({ stableKey }) => stableKey === "incline_dumbbell_press_30deg");
      const comparison = exercise?.performanceTrend.paceComparisons?.find((item) =>
        item.previousSessionId === olderSessionId && item.currentSessionId === newerSessionId,
      );
      expect(comparison).toMatchObject({
        previous: { firstHalf: { meanIntervalSeconds: 60 }, secondHalf: { meanIntervalSeconds: 120 } },
        current: { firstHalf: { meanIntervalSeconds: 120 }, secondHalf: { meanIntervalSeconds: 180 } },
      });
      const persistedLegacyRest = await prisma.strengthSet.findFirstOrThrow({
        where: { sessionExercise: { sessionId: olderSessionId }, setNumber: 2 },
        select: { restBeforeSeconds: true, completedAt: true },
      });
      expect(persistedLegacyRest).toMatchObject({ restBeforeSeconds: 900 });
      expect(persistedLegacyRest.completedAt).toEqual(new Date(new Date(now.getTime() - 9 * 86_400_000).getTime() + 60_000));
      const persistedNewerLegacyRest = await prisma.strengthSet.findFirstOrThrow({
        where: { sessionExercise: { sessionId: newerSessionId }, setNumber: 2 },
        select: { restBeforeSeconds: true, completedAt: true },
      });
      expect(persistedNewerLegacyRest).toMatchObject({ restBeforeSeconds: 15 });
      expect(persistedNewerLegacyRest.completedAt).toEqual(new Date(new Date(now.getTime() - 2 * 86_400_000).getTime() + 120_000));
    } finally {
      await page.close();
    }
  }, 120_000);
});
