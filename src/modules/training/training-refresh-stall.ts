import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { logEvent } from "@/lib/logger";

export const LIVENESS_AUDIT_INTERVAL_MS = 60_000;
const STUCK_AFTER_MS = 10 * 60_000;
let nextLivenessAuditAt = 0;
const CLAIM_LOCK_NAMESPACE = 927002;

/**
 * True while any profile's recalculation holds a live lease. The main loop and the liveness timer
 * both claim work, and two heavy replays at once slow each other until a write times out. The claim
 * lock makes the check and the claim that follows it one step. A stalled run does not block the
 * queue: the audit below revokes its lease, and the lease of a stopped worker expires.
 */
export async function trainingRefreshIsRunningInTransaction(tx: Prisma.TransactionClient): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(CAST(${CLAIM_LOCK_NAMESPACE} AS integer), CAST(0 AS integer))`;
  const rows = await tx.$queryRaw<Array<{ running: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "TrainingRefreshJob"
      WHERE "leaseToken" IS NOT NULL AND "leaseUntil" > clock_timestamp()
    ) AS running
  `;
  return rows[0]?.running === true;
}

export function trainingRefreshJobHasStalledProgress(input: {
  lastProgressAt: Date | null;
  now?: number;
  thresholdMs?: number;
}): boolean {
  const progressAt = input.lastProgressAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  return (input.now ?? Date.now()) - progressAt >= (input.thresholdMs ?? STUCK_AFTER_MS);
}

export function trainingRefreshJobIsStuck(input: {
  dueAt: Date;
  attemptCount: number;
  lastProgressAt: Date | null;
  now?: number;
  thresholdMs?: number;
}): boolean {
  const now = input.now ?? Date.now();
  return input.dueAt.getTime() <= now
    && input.attemptCount > 0
    && trainingRefreshJobHasStalledProgress({
      lastProgressAt: input.lastProgressAt,
      now,
      thresholdMs: input.thresholdMs,
    });
}

export function trainingRefreshJobShouldRevokeLease(input: {
  leaseUntil: Date | null;
  lastProgressAt: Date | null;
  now?: number;
  thresholdMs?: number;
}): boolean {
  const now = input.now ?? Date.now();
  return input.leaseUntil !== null
    && input.leaseUntil.getTime() > now
    && trainingRefreshJobHasStalledProgress({
      lastProgressAt: input.lastProgressAt,
      now,
      thresholdMs: input.thresholdMs,
    });
}

export async function auditTrainingRefreshLiveness(): Promise<number> {
  if (Date.now() < nextLivenessAuditAt) return 0;
  nextLivenessAuditAt = Date.now() + LIVENESS_AUDIT_INTERVAL_MS;
  const repairedNullDueAt = await prisma.$executeRaw`
    UPDATE "TrainingRefreshJob"
    SET "dueAt" = clock_timestamp(),
        "nextAttemptAt" = LEAST("nextAttemptAt", clock_timestamp()),
        "lastProgressStage" = 'recovered-null-due-at',
        "lastProgressAt" = clock_timestamp(),
        "updatedAt" = clock_timestamp()
    WHERE "requestedGeneration" > "completedGeneration"
      AND "dueAt" IS NULL
      AND ("leaseUntil" IS NULL OR "leaseUntil" <= clock_timestamp())
  `;
  if (repairedNullDueAt > 0) logEvent("warn", "training_refresh_null_deadline_recovered", { count: repairedNullDueAt });
  // Revoke an apparently live lease only after a long durable-progress gap.
  // Every publication-capable transaction revalidates the exact lease under
  // the profile lock, so a resumed old worker cannot commit after takeover.
  const revokedStalledLeases = await prisma.$executeRaw`
    UPDATE "TrainingRefreshJob"
    SET "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "nextAttemptAt" = clock_timestamp(),
        "lastErrorType" = 'StalledWorkerProgress',
        "lastErrorAt" = clock_timestamp(),
        "lastProgressStage" = 'stalled-lease-revoked',
        "lastProgressAt" = clock_timestamp(),
        "updatedAt" = clock_timestamp()
    WHERE "requestedGeneration" > "completedGeneration"
      AND "leaseToken" IS NOT NULL
      AND "leaseUntil" > clock_timestamp()
      AND ("lastProgressAt" IS NULL
        OR "lastProgressAt" <= clock_timestamp() - (${STUCK_AFTER_MS} * INTERVAL '1 millisecond'))
  `;
  if (revokedStalledLeases > 0) {
    logEvent("error", "training_refresh_stalled_lease_revoked", { count: revokedStalledLeases });
  }
  const pending = await prisma.$queryRaw<Array<{
    profileId: number; requestedGeneration: number; completedGeneration: number; dirtyFromDate: string | null;
    dueAt: Date; leaseUntil: Date | null; attemptCount: number; lastErrorType: string | null; lastErrorAt: Date | null;
    lastProgressStage: string | null; lastProgressAt: Date | null;
  }>>`
    SELECT "profileId", "requestedGeneration", "completedGeneration", "dirtyFromDate",
      "dueAt", "leaseUntil", "attemptCount",
      "lastErrorType", "lastErrorAt", "lastProgressStage", "lastProgressAt"
    FROM "TrainingRefreshJob"
    WHERE "requestedGeneration" > "completedGeneration"
  `;
  const now = Date.now();
  for (const job of pending) {
    const progressAgeMs = job.lastProgressAt === null ? Number.POSITIVE_INFINITY : now - job.lastProgressAt.getTime();
    const leaseExpired = job.leaseUntil === null || job.leaseUntil.getTime() <= now;
    if (trainingRefreshJobIsStuck({
      dueAt: job.dueAt,
      attemptCount: job.attemptCount,
      lastProgressAt: job.lastProgressAt,
      now,
    })) {
      logEvent("error", "training_refresh_job_stuck", {
        profileId: job.profileId,
        generation: job.requestedGeneration,
        completedGeneration: job.completedGeneration,
        dirtyFromDate: job.dirtyFromDate,
        lastProgressStage: job.lastProgressStage,
        lastErrorType: job.lastErrorType,
        progressAgeMs,
        leaseExpired,
      });
    }
  }
  return revokedStalledLeases;
}
