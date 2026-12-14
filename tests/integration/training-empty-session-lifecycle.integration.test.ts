import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireIsolatedStage01Database } from "../../src/modules/training/testing/require-isolated-database";
import { TrainingRepository } from "../../src/modules/training/training.repository";
import { TrainingService } from "../../src/modules/training/training.service";
import {
  finalizeExpiredLiveTrainingSessions,
  processNextTrainingRefreshJob,
} from "../../src/modules/training/training-refresh-worker";
import { PhysiologyV7PersistenceRepository } from "../../src/modules/model-episodes/physiology-v7-persistence.repository";
import { TRAINING_HISTORY_STAGE01_PROFILE_ID } from "../fixtures/training-history-stage01/fixture-v1";
import type { PrismaClient } from "@prisma/client";

async function clearFixtureUnifiedPublicationBlocks(input: { db: PrismaClient; profileId: number; trainingSessionIds?: readonly number[] }) {
  const repository = new PhysiologyV7PersistenceRepository(input.db);
  for (const sessionId of input.trainingSessionIds ?? []) {
    const sourceKey = String(sessionId);
    const token = await repository.readUnifiedPublicationBlockToken({ profileId: input.profileId, source: "training", sourceKey });
    if (!token) continue;
    const cleared = await repository.clearUnifiedPublicationBlock({
      profileId: input.profileId,
      source: "training",
      sourceKey,
      expectedRevision: token.revision,
      expectedFromDate: token.fromDate,
    });
    if (!cleared) throw new Error("Stage 01 Unified publication fixture fence changed during cleanup.");
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("empty live training session lifecycle PostgreSQL integration", () => {
  let prisma: PrismaClient | undefined;
  beforeAll(async () => {
    requireIsolatedStage01Database(process.env.DATABASE_URL, process.env.BODYCAST_STAGE01_MODE, "test");
    const { PrismaClient } = await import("@prisma/client");
    prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    await prisma.$connect();
    await new TrainingRepository(prisma).listCatalog({ profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID });
  }, 60_000);
  afterAll(async () => { await prisma?.$disconnect(); }, 60_000);
  it("expires a zero-set LIVE session during an idle worker poll with no queued refresh work", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-idle-worker-expiry-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;

      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = empty.id;
      await db.strengthDiarySession.update({
        where: { id: empty.id },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });

      // Earlier suites share this database and leave refresh generations and unacknowledged source changes behind.
      // The idle poll below is global by design, so drain that leftover state before asserting an idle queue.
      await db.$executeRaw`
        UPDATE "TrainingRefreshJob"
        SET "completedGeneration" = "requestedGeneration", "dueAt" = NULL
        WHERE "completedGeneration" < "requestedGeneration"
      `;
      await db.trainingSourceChange.updateMany({
        where: { acknowledgedAt: null },
        data: { acknowledgedAt: new Date() },
      });

      const pendingJobs = await db.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM "TrainingRefreshJob"
        WHERE "requestedGeneration" > "completedGeneration"
      `;
      expect(pendingJobs[0]?.count).toBe(0);
      expect(await db.trainingSourceChange.count({ where: { acknowledgedAt: null } })).toBe(0);

      // This is the production poll body: expiry runs before the poll checks for queued work.
      expect(await processNextTrainingRefreshJob()).toBe(false);
      expect(await db.strengthDiarySession.findUnique({
        where: { id: empty.id },
        select: { id: true },
      })).toBeNull();
      expect(await db.strengthSessionExercise.count({ where: { sessionId: empty.id } })).toBe(0);
    } finally {
      if (sessionId !== null) {
        await clearFixtureUnifiedPublicationBlocks({
          db,
          profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
          trainingSessionIds: [sessionId],
        });
        await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      }
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("deletes expired zero-set live sessions and explicitly finished empty sessions", async () => {
    const db = prisma!;
    let programId: number | null = null;
    const sessionIds: number[] = [];
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-empty-expiry-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;

      const expired = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionIds.push(expired.id);
      await db.strengthDiarySession.update({
        where: { id: expired.id },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });
      expect(await service.getSession(expired.id, TRAINING_HISTORY_STAGE01_PROFILE_ID)).toBeNull();
      expect(await db.strengthDiarySession.findUnique({ where: { id: expired.id }, select: { id: true } })).toBeNull();
      expect(await db.strengthSessionExercise.count({ where: { sessionId: expired.id } })).toBe(0);
      expect(await service.getSession(expired.id, TRAINING_HISTORY_STAGE01_PROFILE_ID)).toBeNull();

      const createdAtFallback = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionIds.push(createdAtFallback.id);
      await db.strengthDiarySession.update({
        where: { id: createdAtFallback.id },
        data: { webStartedAt: null, createdAt: new Date(Date.now() - 31 * 60_000) },
      });
      expect(await service.getSession(createdAtFallback.id, TRAINING_HISTORY_STAGE01_PROFILE_ID)).toBeNull();
      expect(await db.strengthDiarySession.findUnique({ where: { id: createdAtFallback.id }, select: { id: true } })).toBeNull();

      const webStartedAtWins = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionIds.push(webStartedAtWins.id);
      await db.strengthDiarySession.update({
        where: { id: webStartedAtWins.id },
        data: {
          createdAt: new Date(Date.now() - 31 * 60_000),
          webStartedAt: new Date(Date.now() - 5 * 60_000),
        },
      });
      expect((await service.getSession(webStartedAtWins.id, TRAINING_HISTORY_STAGE01_PROFILE_ID))?.status).toBe("ACTIVE");
      expect(await db.strengthDiarySession.findUnique({ where: { id: webStartedAtWins.id }, select: { id: true } }))
        .toEqual({ id: webStartedAtWins.id });
      expect(await service.finishSession(webStartedAtWins.id, TRAINING_HISTORY_STAGE01_PROFILE_ID)).toBeNull();
      expect(await db.strengthDiarySession.findUnique({ where: { id: webStartedAtWins.id }, select: { id: true } })).toBeNull();
      expect(await service.getSession(webStartedAtWins.id, TRAINING_HISTORY_STAGE01_PROFILE_ID)).toBeNull();
    } finally {
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionIds,
      });
      if (sessionIds.length > 0) {
        await db.strengthDiarySession.deleteMany({ where: { id: { in: sessionIds } } });
      }
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  });

  it("finalizes a saved workout and deletes an empty workout from the worker without a session request", async () => {
    const db = prisma!;
    let programId: number | null = null;
    const sessionIds: number[] = [];
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-autonomous-expiry-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;

      const saved = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionIds.push(saved.id);
      const lastSetAt = new Date(Date.now() - 31 * 60_000);
      await service.createSet(saved.id, saved.exercises[0]!.id, {
        reps: 12,
        weightKg: 10,
        completedAt: lastSetAt.toISOString(),
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID, `stage02-autonomous-saved-${saved.id}`);

      expect(await finalizeExpiredLiveTrainingSessions(new Date())).toBeGreaterThanOrEqual(1);
      expect(await db.strengthDiarySession.findUnique({
        where: { id: saved.id },
        select: { status: true, webEndedAt: true },
      })).toEqual({ status: "COMPLETED", webEndedAt: lastSetAt });
      expect(await db.strengthSet.count({ where: { sessionExercise: { sessionId: saved.id } } })).toBe(1);

      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionIds.push(empty.id);
      await db.strengthDiarySession.update({
        where: { id: empty.id },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });

      await finalizeExpiredLiveTrainingSessions(new Date());
      expect(await db.strengthDiarySession.findUnique({ where: { id: empty.id }, select: { id: true } })).toBeNull();
      expect(await db.strengthSessionExercise.count({ where: { sessionId: empty.id } })).toBe(0);
    } finally {
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionIds,
      });
      if (sessionIds.length > 0) {
        await db.strengthDiarySession.deleteMany({ where: { id: { in: sessionIds } } });
      }
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("rejects a stale set write after saved-session expiry wins the profile-lock race", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    let expiryRequest: Promise<Awaited<ReturnType<TrainingService["getSession"]>>> | null = null;
    let staleSetRequest: Promise<{ kind: "created"; set: unknown } | { kind: "rejected"; error: unknown }> | null = null;
    let restoreLockSpy: (() => void) | null = null;
    let releaseExpiry!: () => void;
    const expiryReleased = new Promise<void>((resolve) => { releaseExpiry = resolve; });
    const expiryLockAcquired = deferred();
    const staleWriterWaiting = deferred();
    let expiryTransactionClient: unknown = null;
    const originalLockProfile = PhysiologyV7PersistenceRepository.prototype.lockProfile;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-saved-expiry-race-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;
      const session = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = session.id;
      const lastSetAt = new Date(Date.now() - 31 * 60_000);
      await service.createSet(session.id, session.exercises[0]!.id, {
        reps: 12,
        weightKg: 10,
        completedAt: lastSetAt.toISOString(),
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID, `stage02-saved-expiry-existing-${session.id}`);

      const lockSpy = vi.spyOn(PhysiologyV7PersistenceRepository.prototype, "lockProfile").mockImplementation(async function (
        this: PhysiologyV7PersistenceRepository,
        profileId: number,
      ) {
        const client = (this as unknown as { client: unknown }).client;
        if (expiryTransactionClient === null) {
          expiryTransactionClient = client;
          await originalLockProfile.call(this, profileId);
          expiryLockAcquired.resolve();
          await expiryReleased;
          return;
        }
        if (client !== expiryTransactionClient) staleWriterWaiting.resolve();
        await originalLockProfile.call(this, profileId);
      });
      restoreLockSpy = () => lockSpy.mockRestore();

      expiryRequest = service.getSession(session.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      let timeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          expiryLockAcquired.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("saved-session expiry did not acquire the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      const operationId = `stage02-saved-expiry-stale-write-${session.id}`;
      const staleSetPayload = { reps: 8, weightKg: 12, completedAt: new Date().toISOString() };
      staleSetRequest = service.createSet(session.id, session.exercises[0]!.id, staleSetPayload,
        TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId).then(
        (set) => ({ kind: "created" as const, set }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      timeout = null;
      try {
        await Promise.race([
          staleWriterWaiting.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("stale set writer did not reach the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      let advisoryWaitObserved = false;
      const advisoryWaitDeadline = Date.now() + 5_000;
      while (Date.now() < advisoryWaitDeadline) {
        const waiting = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND wait_event = 'advisory'
            AND query ILIKE '%pg_advisory_xact_lock%'
        `;
        if (waiting.length > 0) {
          advisoryWaitObserved = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(advisoryWaitObserved).toBe(true);

      releaseExpiry();
      const [finished, staleSetResult] = await Promise.all([expiryRequest, staleSetRequest]);
      expect(finished?.status).toBe("COMPLETED");
      expect(finished?.webEndedAt).toBe(lastSetAt.toISOString());
      expect(staleSetResult.kind).toBe("rejected");
      if (staleSetResult.kind !== "rejected") throw new Error("a stale writer unexpectedly created a set");
      expect(String(staleSetResult.error)).toContain("Training inputs changed while this request was being prepared");
      expect(await db.strengthDiarySession.findUnique({
        where: { id: session.id },
        select: { status: true, webEndedAt: true },
      })).toEqual({ status: "COMPLETED", webEndedAt: lastSetAt });
      expect(await db.strengthSet.count({ where: { sessionExercise: { sessionId: session.id } } })).toBe(1);
      expect(await db.trainingSetCreateOperation.findUnique({
        where: { profileId_operationId: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId } },
        select: { state: true, canonicalSetId: true },
      })).toEqual({ state: "REJECTED", canonicalSetId: null });
      await expect(service.createSet(session.id, session.exercises[0]!.id, staleSetPayload,
        TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId)).rejects.toThrow(
        "Training inputs changed while this request was being prepared",
      );
      expect(await db.strengthSet.count({ where: { sessionExercise: { sessionId: session.id } } })).toBe(1);
    } finally {
      releaseExpiry();
      restoreLockSpy?.();
      if (expiryRequest) await expiryRequest.catch(() => null);
      if (staleSetRequest) await staleSetRequest.catch(() => null);
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionId === null ? [] : [sessionId],
      });
      if (sessionId !== null) await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("preserves a first set that commits after empty-session expiry is selected", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    let releaseExpiry!: () => void;
    let markExpiryCandidate!: () => void;
    const expiryReleased = new Promise<void>((resolve) => { releaseExpiry = resolve; });
    const expiryCandidateSelected = new Promise<void>((resolve) => { markExpiryCandidate = resolve; });
    let expiryRequest: Promise<Awaited<ReturnType<TrainingService["getSession"]>>> | null = null;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-empty-expiry-race-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;
      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = empty.id;
      const exerciseId = empty.exercises[0]!.id;
      await db.strengthDiarySession.update({
        where: { id: empty.id },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });

      class PausedExpiryRepository extends TrainingRepository {
        override async finishInactiveSessions(input: { profileId: number; now?: Date }) {
          const candidates = await super.finishInactiveSessions(input);
          if (candidates.some(({ id, action }) => id === empty.id && action === "delete-empty")) {
            markExpiryCandidate();
            await expiryReleased;
          }
          return candidates;
        }
      }

      const expiryService = new TrainingService(db, new PausedExpiryRepository(db));
      expiryRequest = expiryService.getSession(empty.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      let timeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          expiryCandidateSelected,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("expired empty-session candidate was not selected")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      const createdSet = await service.createSet(empty.id, exerciseId, {
        reps: 12,
        weightKg: 10,
        completedAt: new Date().toISOString(),
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID, `stage02-empty-expiry-race-${empty.id}`);
      releaseExpiry();
      const resumed = await expiryRequest;

      expect(createdSet.reps).toBe(12);
      expect(resumed?.status).toBe("ACTIVE");
      expect(resumed?.exercises.flatMap(({ sets }) => sets).map(({ id }) => id)).toContain(createdSet.id);
      expect(await db.strengthDiarySession.findUnique({
        where: { id: empty.id },
        select: { status: true },
      })).toEqual({ status: "ACTIVE" });
      expect(await db.strengthSet.count({ where: { id: createdSet.id } })).toBe(1);
      expect(await db.trainingSetCreateOperation.findFirst({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, sessionId: empty.id },
        select: { state: true },
      })).toEqual({ state: "COMMITTED" });
      expect((await service.getSession(empty.id, TRAINING_HISTORY_STAGE01_PROFILE_ID))?.status).toBe("ACTIVE");
    } finally {
      releaseExpiry();
      if (expiryRequest) await expiryRequest.catch(() => null);
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionId === null ? [] : [sessionId],
      });
      if (sessionId !== null) await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("rejects a stale set writer when empty-session expiry wins the profile-lock race", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    let expiryRequest: Promise<Awaited<ReturnType<TrainingService["getSession"]>>> | null = null;
    let staleSetRequest: Promise<{ kind: "created"; set: unknown } | { kind: "rejected"; error: unknown }> | null = null;
    let restoreLockSpy: (() => void) | null = null;
    let releaseExpiryDelete!: () => void;
    const expiryDeleteReleased = new Promise<void>((resolve) => { releaseExpiryDelete = resolve; });
    const expiryLockAcquired = deferred();
    const staleWriterWaiting = deferred();
    let deleteTransactionClient: unknown = null;
    const originalLockProfile = PhysiologyV7PersistenceRepository.prototype.lockProfile;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-empty-expiry-delete-wins-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;
      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = empty.id;
      const exerciseId = empty.exercises[0]!.id;
      await db.strengthDiarySession.update({
        where: { id: empty.id },
        data: { webStartedAt: new Date(Date.now() - 31 * 60_000) },
      });

      const lockSpy = vi.spyOn(PhysiologyV7PersistenceRepository.prototype, "lockProfile").mockImplementation(async function (
        this: PhysiologyV7PersistenceRepository,
        profileId: number,
      ) {
        const client = (this as unknown as { client: unknown }).client;
        if (deleteTransactionClient === null) {
          deleteTransactionClient = client;
          await originalLockProfile.call(this, profileId);
          expiryLockAcquired.resolve();
          await expiryDeleteReleased;
          return;
        }
        if (client !== deleteTransactionClient) staleWriterWaiting.resolve();
        await originalLockProfile.call(this, profileId);
      });
      restoreLockSpy = () => lockSpy.mockRestore();

      expiryRequest = service.getSession(empty.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      let timeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          expiryLockAcquired.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("expiry did not acquire the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      const operationId = `stage02-expired-session-stale-writer-${empty.id}`;
      const staleSetPayload = {
        reps: 12,
        weightKg: 10,
        completedAt: new Date().toISOString(),
      };
      staleSetRequest = service.createSet(empty.id, exerciseId, staleSetPayload, TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId).then(
        (set) => ({ kind: "created" as const, set }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      timeout = null;
      try {
        await Promise.race([
          staleWriterWaiting.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("stale set writer did not reach the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      let advisoryWaitObserved = false;
      const advisoryWaitDeadline = Date.now() + 5_000;
      while (Date.now() < advisoryWaitDeadline) {
        const waiting = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND wait_event = 'advisory'
            AND query ILIKE '%pg_advisory_xact_lock%'
        `;
        if (waiting.length > 0) {
          advisoryWaitObserved = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(advisoryWaitObserved).toBe(true);

      releaseExpiryDelete();
      const [expiredSession, staleSetResult] = await Promise.all([expiryRequest, staleSetRequest]);
      expect(expiredSession).toBeNull();
      expect(staleSetResult.kind).toBe("rejected");
      if (staleSetResult.kind !== "rejected") throw new Error("a stale writer unexpectedly created a set");
      expect(String(staleSetResult.error)).toContain("session exercise not found");
      expect(await db.strengthDiarySession.findUnique({ where: { id: empty.id }, select: { id: true } })).toBeNull();
      expect(await db.strengthSessionExercise.findUnique({ where: { id: exerciseId }, select: { id: true } })).toBeNull();
      expect(await db.strengthSet.count({ where: { sessionExercise: { sessionId: empty.id } } })).toBe(0);
      expect(await db.trainingSetCreateOperation.count({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId },
      })).toBe(0);
      await expect(service.createSet(empty.id, exerciseId, staleSetPayload, TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId))
        .rejects.toThrow("session exercise not found");
      expect(await db.trainingSetCreateOperation.count({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId },
      })).toBe(0);
    } finally {
      releaseExpiryDelete();
      restoreLockSpy?.();
      if (expiryRequest) await expiryRequest.catch(() => null);
      if (staleSetRequest) await staleSetRequest.catch(() => null);
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionId === null ? [] : [sessionId],
      });
      if (sessionId !== null) await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("preserves a first set when it commits after manual finish reads an empty session", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    let releaseFinish!: () => void;
    const finishReleased = new Promise<void>((resolve) => { releaseFinish = resolve; });
    const finishReadEmpty = deferred();
    let finishRequest: ReturnType<TrainingService["finishSession"]> | null = null;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-empty-finish-set-wins-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;
      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = empty.id;
      const exerciseId = empty.exercises[0]!.id;

      class PausedDeleteRepository extends TrainingRepository {
        override async deleteDiarySession(
          id: number,
          profileId: number,
          options: { onlyIfEmptyActiveLive?: boolean } = {},
        ) {
          if (id === empty.id && options.onlyIfEmptyActiveLive) {
            finishReadEmpty.resolve();
            await finishReleased;
          }
          return super.deleteDiarySession(id, profileId, options);
        }
      }

      const finishService = new TrainingService(db, new PausedDeleteRepository(db));
      finishRequest = finishService.finishSession(empty.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      let timeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          finishReadEmpty.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("manual finish did not read the empty session")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      const createdSet = await service.createSet(empty.id, exerciseId, {
        reps: 12,
        weightKg: 10,
        completedAt: new Date().toISOString(),
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID, `stage02-empty-finish-set-wins-${empty.id}`);
      releaseFinish();
      const finished = await finishRequest;

      expect(finished?.status).toBe("COMPLETED");
      expect(finished?.exercises.flatMap(({ sets }) => sets).map(({ id }) => id)).toContain(createdSet.id);
      expect(await db.strengthDiarySession.findUnique({
        where: { id: empty.id },
        select: { status: true },
      })).toEqual({ status: "COMPLETED" });
      expect(await db.strengthSet.count({ where: { id: createdSet.id } })).toBe(1);
      expect(await db.trainingSetCreateOperation.findFirst({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, sessionId: empty.id },
        select: { state: true },
      })).toEqual({ state: "COMMITTED" });
    } finally {
      releaseFinish();
      if (finishRequest) await finishRequest.catch(() => null);
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionId === null ? [] : [sessionId],
      });
      if (sessionId !== null) await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

  it("rejects a stale set writer when manual finish wins the profile-lock race", async () => {
    const db = prisma!;
    let programId: number | null = null;
    let sessionId: number | null = null;
    let finishRequest: ReturnType<TrainingService["finishSession"]> | null = null;
    let staleSetRequest: Promise<{ kind: "created"; set: unknown } | { kind: "rejected"; error: unknown }> | null = null;
    let restoreLockSpy: (() => void) | null = null;
    let releaseFinishDelete!: () => void;
    const finishDeleteReleased = new Promise<void>((resolve) => { releaseFinishDelete = resolve; });
    const finishLockAcquired = deferred();
    const staleWriterWaiting = deferred();
    let finishTransactionClient: unknown = null;
    const originalLockProfile = PhysiologyV7PersistenceRepository.prototype.lockProfile;
    try {
      const service = new TrainingService(db);
      const catalog = await db.exerciseCatalog.findUniqueOrThrow({
        where: { profileId_stableKey: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, stableKey: "incline_dumbbell_press_30deg" } },
        select: { id: true },
      });
      const program = await service.createProgram({
        name: `stage02-empty-finish-delete-wins-${Date.now()}`,
        exercises: [{ catalogId: catalog.id, plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT" }],
      }, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      programId = program.id;
      const empty = await service.startSession(program.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      sessionId = empty.id;
      const exerciseId = empty.exercises[0]!.id;

      const lockSpy = vi.spyOn(PhysiologyV7PersistenceRepository.prototype, "lockProfile").mockImplementation(async function (
        this: PhysiologyV7PersistenceRepository,
        profileId: number,
      ) {
        const client = (this as unknown as { client: unknown }).client;
        if (finishTransactionClient === null) {
          finishTransactionClient = client;
          await originalLockProfile.call(this, profileId);
          finishLockAcquired.resolve();
          await finishDeleteReleased;
          return;
        }
        if (client !== finishTransactionClient) staleWriterWaiting.resolve();
        await originalLockProfile.call(this, profileId);
      });
      restoreLockSpy = () => lockSpy.mockRestore();

      finishRequest = service.finishSession(empty.id, TRAINING_HISTORY_STAGE01_PROFILE_ID);
      let timeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          finishLockAcquired.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("manual finish did not acquire the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }

      const operationId = `stage02-manual-finish-stale-writer-${empty.id}`;
      const staleSetPayload = { reps: 12, weightKg: 10, completedAt: new Date().toISOString() };
      staleSetRequest = service.createSet(empty.id, exerciseId, staleSetPayload, TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId).then(
        (set) => ({ kind: "created" as const, set }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      timeout = null;
      try {
        await Promise.race([
          staleWriterWaiting.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("stale set writer did not reach the profile lock")), 5_000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      let advisoryWaitObserved = false;
      const advisoryWaitDeadline = Date.now() + 5_000;
      while (Date.now() < advisoryWaitDeadline) {
        const waiting = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND wait_event = 'advisory'
            AND query ILIKE '%pg_advisory_xact_lock%'
        `;
        if (waiting.length > 0) {
          advisoryWaitObserved = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(advisoryWaitObserved).toBe(true);

      releaseFinishDelete();
      const [finished, staleSetResult] = await Promise.all([finishRequest, staleSetRequest]);
      expect(finished).toBeNull();
      expect(staleSetResult.kind).toBe("rejected");
      if (staleSetResult.kind !== "rejected") throw new Error("a stale writer unexpectedly created a set");
      expect(String(staleSetResult.error)).toContain("session exercise not found");
      expect(await db.strengthDiarySession.findUnique({ where: { id: empty.id }, select: { id: true } })).toBeNull();
      expect(await db.strengthSessionExercise.findUnique({ where: { id: exerciseId }, select: { id: true } })).toBeNull();
      expect(await db.strengthSet.count({ where: { sessionExercise: { sessionId: empty.id } } })).toBe(0);
      expect(await db.trainingSetCreateOperation.count({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId },
      })).toBe(0);
      await expect(service.createSet(empty.id, exerciseId, staleSetPayload, TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId))
        .rejects.toThrow("session exercise not found");
      expect(await db.trainingSetCreateOperation.count({
        where: { profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID, operationId },
      })).toBe(0);
    } finally {
      releaseFinishDelete();
      restoreLockSpy?.();
      if (finishRequest) await finishRequest.catch(() => null);
      if (staleSetRequest) await staleSetRequest.catch(() => null);
      await clearFixtureUnifiedPublicationBlocks({
        db,
        profileId: TRAINING_HISTORY_STAGE01_PROFILE_ID,
        trainingSessionIds: sessionId === null ? [] : [sessionId],
      });
      if (sessionId !== null) await db.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      if (programId !== null) await db.trainingProgram.deleteMany({ where: { id: programId } });
    }
  }, 90_000);

});
