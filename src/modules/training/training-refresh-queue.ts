import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { getTrainingRefreshWorkerLease } from "./training-refresh-worker-context";
import { modelRefreshCadenceFor, nextModelRefreshSlot } from "./model-refresh-schedule";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";

export type TrainingRefreshDatabaseClient = PrismaClient | Prisma.TransactionClient;
type TransactionClient = Prisma.TransactionClient;

export function isManualModelRecalculationGenerationPending(input: {
  requestedGeneration: number;
  completedGeneration: number;
  manualRecalculationGeneration: number;
}): boolean {
  return input.manualRecalculationGeneration > input.completedGeneration
    && input.manualRecalculationGeneration <= input.requestedGeneration;
}

export type TrainingRefreshDeadlineMode = "training-debounce" | "health-fast" | "stepper-fast";

export type TrainingSourceChangeEvidence = {
  profileId: number;
  operationKind: string;
  affectedSessionIds: readonly number[];
  affectedExerciseIds?: readonly number[];
  affectedSetIds?: readonly number[];
  affectedWorkoutIds?: readonly number[];
  publicationBlockSourceKeys?: readonly string[];
  oldSourceIdentity?: Prisma.InputJsonValue;
  newSourceIdentity?: Prisma.InputJsonValue;
  oldEventInstants?: Prisma.InputJsonValue;
  newEventInstants?: Prisma.InputJsonValue;
  oldModelDates: readonly string[];
  newModelDates?: readonly string[];
  evidenceComplete?: boolean;
  /** Health-derived linked-source changes are fast and must preserve an existing Training debounce. */
  deadlineMode?: TrainingRefreshDeadlineMode;
};

function dateRange(dates: readonly string[]): { from: string | null; to: string | null } {
  const valid = [...new Set(dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
  return { from: valid[0] ?? null, to: valid.at(-1) ?? null };
}

function intArray(values: readonly number[]): Prisma.Sql {
  return values.length === 0
    ? Prisma.sql`ARRAY[]::INTEGER[]`
    : Prisma.sql`ARRAY[${Prisma.join([...new Set(values)])}]::INTEGER[]`;
}

/** Next daily model slot for this profile, in the active model's timezone (UTC without one). */
export async function nextDailyModelRefreshSlotInTransaction(tx: TransactionClient, profileId: number): Promise<Date> {
  const [episode, profile] = await Promise.all([
    tx.modelEpisode.findFirst({ where: { profileId, active: true }, select: { timezone: true } }),
    tx.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true } }),
  ]);
  const cadence = modelRefreshCadenceFor(resolveHealthSyncPreferences(profile?.healthSyncPreferences).healthSyncEnabled);
  return nextModelRefreshSlot({ profileId, now: new Date(), timezone: episode?.timezone ?? null, cadence });
}

/**
 * Persist the source evidence and due work in the same bounded transaction as
 * the Training write. The SQL clock anchor is evaluated after the caller's
 * source/invalidation statements; the queue row is invisible until commit.
 */
export async function enqueueTrainingSourceChangeInTransaction(
  tx: TransactionClient,
  input: TrainingSourceChangeEvidence,
): Promise<number> {
  // Keep the same lock order as worker claim/finalization and all physiology
  // writers: profile advisory lock before the durable queue row.
  await new PhysiologyV7PersistenceRepository(tx).lockProfile(input.profileId);
  const dates = dateRange([...input.oldModelDates, ...(input.newModelDates ?? [])]);
  const affectedSessionIds = [...new Set(input.affectedSessionIds)].sort((a, b) => a - b);
  const affectedExerciseIds = [...new Set(input.affectedExerciseIds ?? [])].sort((a, b) => a - b);
  const affectedSetIds = [...new Set(input.affectedSetIds ?? [])].sort((a, b) => a - b);
  const affectedWorkoutIds = [...new Set(input.affectedWorkoutIds ?? [])].sort((a, b) => a - b);
  const publicationBlockSourceKeys = [...new Set(input.publicationBlockSourceKeys ?? [])].sort();
  // No source write replays the model. Its durable generation waits for the
  // profile's daily slot; a pending earlier due time (manual or retry) wins.
  const dailySlot = await nextDailyModelRefreshSlotInTransaction(tx, input.profileId);
  const insertDueAt = Prisma.sql`${dailySlot}`;
  const conflictDueAt = Prisma.sql`CASE
        WHEN existing."requestedGeneration" > existing."completedGeneration" AND existing."dueAt" IS NOT NULL
          THEN LEAST(existing."dueAt", ${dailySlot})
        ELSE ${dailySlot}
      END`;

  const [job] = await tx.$queryRaw<Array<{ requestedGeneration: number }>>(Prisma.sql`
    INSERT INTO "TrainingRefreshJob" AS existing (
      "profileId", "requestedGeneration", "completedGeneration", "dueAt",
      "dirtyFromDate", "dirtyToDate", "affectedSessionIds", "nextAttemptAt",
      "attemptCount", "lastProgressStage", "lastProgressAt", "createdAt", "updatedAt"
    ) VALUES (
      ${input.profileId}, 1, 0, ${insertDueAt},
      ${dates.from}, ${dates.to}, ${intArray(affectedSessionIds)}, clock_timestamp(),
      0, 'queued', clock_timestamp(), clock_timestamp(), clock_timestamp()
    )
    ON CONFLICT ("profileId") DO UPDATE SET
      "requestedGeneration" = existing."requestedGeneration" + 1,
      "dueAt" = ${conflictDueAt},
      "dirtyFromDate" = CASE
        WHEN existing."dirtyFromDate" IS NULL THEN EXCLUDED."dirtyFromDate"
        WHEN EXCLUDED."dirtyFromDate" IS NULL THEN existing."dirtyFromDate"
        ELSE LEAST(existing."dirtyFromDate", EXCLUDED."dirtyFromDate")
      END,
      "dirtyToDate" = CASE
        WHEN existing."dirtyToDate" IS NULL THEN EXCLUDED."dirtyToDate"
        WHEN EXCLUDED."dirtyToDate" IS NULL THEN existing."dirtyToDate"
        ELSE GREATEST(existing."dirtyToDate", EXCLUDED."dirtyToDate")
      END,
      "affectedSessionIds" = ARRAY(
        SELECT DISTINCT affectedSessionId
        FROM unnest(existing."affectedSessionIds" || EXCLUDED."affectedSessionIds") AS affected(affectedSessionId)
        ORDER BY affectedSessionId
      ),
      -- A live worker lease must survive: clearing it would let a second worker claim the
      -- profile and replay concurrently. The running worker picks up the bumped generation.
      "leaseToken" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp()
        THEN existing."leaseToken" ELSE NULL END,
      "leaseUntil" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp()
        THEN existing."leaseUntil" ELSE NULL END,
      "nextAttemptAt" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."nextAttemptAt" ELSE clock_timestamp() END,
      "attemptCount" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."attemptCount" ELSE 0 END,
      "lastAttemptAt" = NULL,
      "lastErrorType" = NULL,
      "lastErrorAt" = NULL,
      "lastProgressStage" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."lastProgressStage" ELSE 'queued' END,
      "lastProgressAt" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."lastProgressAt" ELSE clock_timestamp() END,
      "updatedAt" = clock_timestamp()
    RETURNING "requestedGeneration"
  `);
  if (!job) throw new Error("Training refresh queue upsert returned no generation");

  await tx.trainingSourceChange.create({
    data: {
      sourceChangeId: randomUUID(),
      profileId: input.profileId,
      generation: job.requestedGeneration,
      operationKind: input.operationKind,
      evidenceComplete: input.evidenceComplete ?? true,
      affectedSessionIds,
      affectedExerciseIds,
      affectedSetIds,
      affectedWorkoutIds,
      publicationBlockSourceKeys,
      ...(input.oldSourceIdentity === undefined ? {} : { oldSourceIdentity: input.oldSourceIdentity }),
      ...(input.newSourceIdentity === undefined ? {} : { newSourceIdentity: input.newSourceIdentity }),
      ...(input.oldEventInstants === undefined ? {} : { oldEventInstants: input.oldEventInstants }),
      ...(input.newEventInstants === undefined ? {} : { newEventInstants: input.newEventInstants }),
      oldModelDates: [...new Set(input.oldModelDates)].sort(),
      newModelDates: [...new Set(input.newModelDates ?? [])].sort(),
    },
  });
  return job.requestedGeneration;
}

/** Queue an explicit full model refresh without fabricating a source mutation. */
export async function enqueueManualModelRecalculationInTransaction(
  tx: TransactionClient,
  input: { profileId: number; dirtyFromDate: string },
): Promise<number> {
  await new PhysiologyV7PersistenceRepository(tx).lockProfile(input.profileId);
  const [pendingJob] = await tx.$queryRaw<Array<{
    requestedGeneration: number;
    completedGeneration: number;
    manualRecalculationGeneration: number;
  }>>(Prisma.sql`
    SELECT "requestedGeneration", "completedGeneration", "manualRecalculationGeneration"
    FROM "TrainingRefreshJob"
    WHERE "profileId" = ${input.profileId}
    FOR UPDATE
  `);
  if (pendingJob && isManualModelRecalculationGenerationPending(pendingJob)) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "TrainingRefreshJob"
      SET "dueAt" = CASE WHEN "lastProgressStage" IN ('retry-wait', 'awaiting-model-data', 'queued') THEN clock_timestamp() ELSE "dueAt" END,
          "nextAttemptAt" = CASE WHEN "lastProgressStage" IN ('retry-wait', 'awaiting-model-data', 'queued') THEN clock_timestamp() ELSE "nextAttemptAt" END,
          "attemptCount" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN 0 ELSE "attemptCount" END,
          "lastAttemptAt" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN NULL ELSE "lastAttemptAt" END,
          "lastErrorType" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN NULL ELSE "lastErrorType" END,
          "lastErrorAt" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN NULL ELSE "lastErrorAt" END,
          "lastProgressStage" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN 'queued' ELSE "lastProgressStage" END,
          "lastProgressAt" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN clock_timestamp() ELSE "lastProgressAt" END,
          "updatedAt" = CASE WHEN "lastProgressStage" = 'retry-wait' THEN clock_timestamp() ELSE "updatedAt" END
      WHERE "profileId" = ${input.profileId}
    `);
    return pendingJob.requestedGeneration;
  }
  const [job] = await tx.$queryRaw<Array<{ requestedGeneration: number }>>(Prisma.sql`
    INSERT INTO "TrainingRefreshJob" AS existing (
      "profileId", "requestedGeneration", "completedGeneration", "manualRecalculationGeneration",
      "dueAt", "dirtyFromDate", "nextAttemptAt", "attemptCount",
      "lastProgressStage", "lastProgressAt", "createdAt", "updatedAt"
    ) VALUES (
      ${input.profileId}, 1, 0, 1, clock_timestamp(), ${input.dirtyFromDate},
      clock_timestamp(), 0, 'queued', clock_timestamp(), clock_timestamp(), clock_timestamp()
    )
    ON CONFLICT ("profileId") DO UPDATE SET
      "requestedGeneration" = existing."requestedGeneration" + 1,
      "manualRecalculationGeneration" = existing."requestedGeneration" + 1,
      "dueAt" = clock_timestamp(),
      "dirtyFromDate" = CASE
        WHEN existing."dirtyFromDate" IS NULL THEN EXCLUDED."dirtyFromDate"
        ELSE LEAST(existing."dirtyFromDate", EXCLUDED."dirtyFromDate")
      END,
      -- A live worker lease must survive: clearing it would let a second worker claim the
      -- profile and replay concurrently. The running worker picks up the bumped generation.
      "leaseToken" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp()
        THEN existing."leaseToken" ELSE NULL END,
      "leaseUntil" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp()
        THEN existing."leaseUntil" ELSE NULL END,
      "nextAttemptAt" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."nextAttemptAt" ELSE clock_timestamp() END,
      "attemptCount" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."attemptCount" ELSE 0 END,
      "lastAttemptAt" = NULL,
      "lastErrorType" = NULL,
      "lastErrorAt" = NULL,
      "lastProgressStage" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."lastProgressStage" ELSE 'queued' END,
      "lastProgressAt" = CASE WHEN existing."leaseUntil" IS NOT NULL AND existing."leaseUntil" > clock_timestamp() THEN existing."lastProgressAt" ELSE clock_timestamp() END,
      "updatedAt" = clock_timestamp()
    RETURNING "requestedGeneration"
  `);
  if (!job) throw new Error("Manual model recalculation queue upsert returned no generation");
  return job.requestedGeneration;
}

export type PendingTrainingRefresh = {
  requestedGeneration: number;
  completedGeneration: number;
  dirtyFromDate: string | null;
  dirtyToDate: string | null;
  affectedSessionIds: number[];
  attemptCount: number;
  leaseToken: string;
  lastProgressAt: Date | null;
  lastProgressStage: string | null;
};

export type TrainingRefreshVisibilityFence = {
  requestedGeneration: number;
  completedGeneration: number;
  dirtyFromDate: string | null;
  dirtyToDate: string | null;
  /** True only while a worker holds an unexpired lease on the job. */
  workerRunning?: boolean;
};

export type ActiveEnergyConvergenceVisibilityFence = {
  active: boolean;
  revision: number | null;
  fromDate: string | null;
  lifecycleUpdatedAt: string | null;
} | null;

export async function readActiveEnergyConvergenceVisibilityFence(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
): Promise<ActiveEnergyConvergenceVisibilityFence> {
  const delegate = (client as unknown as {
    unifiedPublicationBlock?: { findUnique?: unknown };
  }).unifiedPublicationBlock;
  if (typeof delegate?.findUnique !== "function") return null;
  const lifecycleDelegate = (client as unknown as {
    physiologyV7Lifecycle?: { findUnique?: unknown };
  }).physiologyV7Lifecycle;
  const [block, lifecycle] = await Promise.all([
    client.unifiedPublicationBlock.findUnique({
      where: { profileId_source_sourceKey: { profileId, source: "active_energy", sourceKey: "convergence" } },
      select: { revision: true, fromDate: true },
    }),
    typeof lifecycleDelegate?.findUnique === "function"
      ? client.physiologyV7Lifecycle.findUnique({ where: { profileId }, select: { updatedAt: true } })
      : Promise.resolve(null),
  ]);
  return {
    active: block !== null,
    revision: block?.revision ?? null,
    fromDate: block?.fromDate ?? null,
    lifecycleUpdatedAt: lifecycle?.updatedAt instanceof Date ? lifecycle.updatedAt.toISOString() : null,
  };
}

export async function activeEnergyConvergenceFenceChanged(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
  before: ActiveEnergyConvergenceVisibilityFence,
): Promise<boolean> {
  const after = await readActiveEnergyConvergenceVisibilityFence(client, profileId);
  return before?.active !== after?.active
    || before?.revision !== after?.revision
    || before?.fromDate !== after?.fromDate
    || before?.lifecycleUpdatedAt !== after?.lifecycleUpdatedAt;
}

export async function readTrainingRefreshVisibilityFence(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
): Promise<TrainingRefreshVisibilityFence | null> {
  const delegate = (client as unknown as {
    trainingRefreshJob?: { findUnique?: unknown };
  }).trainingRefreshJob;
  if (typeof delegate?.findUnique !== "function") return null;
  const job = await client.trainingRefreshJob.findUnique({
    where: { profileId },
    select: {
      requestedGeneration: true, completedGeneration: true, dirtyFromDate: true, dirtyToDate: true,
      leaseToken: true, leaseUntil: true,
    },
  });
  if (job === null) return null;
  return {
    requestedGeneration: job.requestedGeneration,
    completedGeneration: job.completedGeneration,
    dirtyFromDate: job.dirtyFromDate,
    dirtyToDate: job.dirtyToDate,
    workerRunning: job.leaseToken !== null && job.leaseToken !== undefined
      && job.leaseUntil !== null && job.leaseUntil !== undefined
      && new Date(job.leaseUntil).getTime() > Date.now(),
  };
}

/**
 * A durable generation is waiting for its daily slot, a manual request, or a retry.
 * Writers use this to coalesce work. Readers must not: a waiting generation does not
 * rewrite saved rows, so they gate on {@link isTrainingRefreshRunning} instead.
 */
export function isTrainingRefreshPending(fence: TrainingRefreshVisibilityFence | null): boolean {
  return fence !== null && fence.requestedGeneration > fence.completedGeneration;
}

/**
 * Only a live worker lease rewrites the saved model. A pending generation that
 * is still waiting does not, so readers may keep serving the last saved state.
 */
/** Queued job counters and its due instant; null when no job exists. Read-only. */
export async function readTrainingRefreshDueSlot(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
): Promise<{ requestedGeneration: number; completedGeneration: number; dueAt: Date | null } | null> {
  const delegate = (client as unknown as { trainingRefreshJob?: { findUnique?: unknown } }).trainingRefreshJob;
  if (typeof delegate?.findUnique !== "function") return null;
  const job = await client.trainingRefreshJob.findUnique({
    where: { profileId },
    select: { requestedGeneration: true, completedGeneration: true, dueAt: true },
  });
  return job ? { requestedGeneration: job.requestedGeneration, completedGeneration: job.completedGeneration, dueAt: job.dueAt ?? null } : null;
}

export function isTrainingRefreshRunning(fence: TrainingRefreshVisibilityFence | null): boolean {
  return fence?.workerRunning === true;
}

/** Only the live worker holding this exact DB lease may read its in-progress generation. */
export async function trainingRefreshWorkerOwnsGeneration(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
  requestedGeneration: number | null | undefined,
): Promise<boolean> {
  const lease = getTrainingRefreshWorkerLease();
  if (!lease || lease.profileId !== profileId || lease.requestedGeneration !== requestedGeneration) return false;
  const rows = await client.$queryRaw<Array<{ owned: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "TrainingRefreshJob"
      WHERE "profileId" = ${lease.profileId}
        AND "requestedGeneration" = ${lease.requestedGeneration}
        AND "leaseToken" = ${lease.leaseToken}
        AND "leaseUntil" > clock_timestamp()
    ) AS owned
  `);
  return rows[0]?.owned === true;
}

/**
 * Revalidate a read which spans multiple queries before returning model data.
 * Only a completed generation or a worker lease starting or ending can rewrite
 * saved rows. A newly queued request does not, so it must not fail a read.
 */
export async function trainingRefreshFenceChanged(
  client: TrainingRefreshDatabaseClient,
  profileId: number,
  before: TrainingRefreshVisibilityFence | null,
): Promise<boolean> {
  const after = await readTrainingRefreshVisibilityFence(client, profileId);
  return before?.completedGeneration !== after?.completedGeneration
    || (before?.workerRunning ?? false) !== (after?.workerRunning ?? false);
}

export async function readTrainingSourceChanges(
  client: PrismaClient | TransactionClient,
  profileId: number,
  throughGeneration: number,
) {
  return client.trainingSourceChange.findMany({
    where: {
      profileId,
      generation: { lte: throughGeneration },
      acknowledgedAt: null,
    },
    orderBy: [{ generation: "asc" }, { createdAt: "asc" }, { sourceChangeId: "asc" }],
  });
}
