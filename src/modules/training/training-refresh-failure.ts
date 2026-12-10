import { prisma } from "@/lib/db/prisma";
import { isAwaitingModelDataError } from "@/modules/model-episodes/awaiting-model-data";
import { ensureActiveModelEpisode } from "@/modules/model-episodes/model-episode.service";
import {
  enqueueManualModelRecalculationInTransaction,
  nextDailyModelRefreshSlotInTransaction,
} from "./training-refresh-queue";

/** Stable, log-safe name of a failure; anything that is not a plain error name becomes generic. */
export function safeErrorType(error: unknown): string {
  const name = error instanceof Error ? error.name : "UnknownError";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(name) ? name : "TrainingRefreshError";
}

/**
 * Waiting for profile data cannot be shortened by retries: park the job until the next daily
 * slot. New source changes keep the same slot, and a manual recalculation wakes it immediately.
 * Returns false when the error is not a waiting-for-data error, so the caller retries instead.
 */
export async function parkIfAwaitingModelData(
  lease: Readonly<{ profileId: number; leaseToken: string }>,
  error: unknown,
): Promise<boolean> {
  if (!isAwaitingModelDataError(error)) return false;
  await prisma.$transaction(async (tx) => {
    const slot = await nextDailyModelRefreshSlotInTransaction(tx, lease.profileId);
    await tx.$executeRaw`
      UPDATE "TrainingRefreshJob"
      SET "leaseToken" = NULL,
          "leaseUntil" = NULL,
          "dueAt" = ${slot},
          "nextAttemptAt" = ${slot},
          "attemptCount" = 0,
          "lastErrorType" = ${safeErrorType(error)},
          "lastErrorAt" = clock_timestamp(),
          "lastProgressStage" = 'awaiting-model-data',
          "lastProgressAt" = clock_timestamp(),
          "updatedAt" = clock_timestamp()
      WHERE "profileId" = ${lease.profileId}
        AND "leaseToken" = ${lease.leaseToken}
        AND "leaseUntil" > clock_timestamp()
    `;
  }, { maxWait: 10_000, timeout: 15_000 });
  return true;
}

/**
 * A profile without an active model gets one as soon as its history supports it. Insufficient
 * history throws, and the caller parks the job until the next daily slot instead of retrying.
 */
export async function ensureModelEpisodeForRefresh(profileId: number): Promise<void> {
  const ensured = await ensureActiveModelEpisode(profileId);
  if (!ensured.created) return;
  await prisma.$transaction(async (tx) => enqueueManualModelRecalculationInTransaction(tx, {
    profileId,
    dirtyFromDate: ensured.episode.startDate,
  }));
}
