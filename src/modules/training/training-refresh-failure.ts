import { prisma } from "@/lib/db/prisma";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { isAwaitingModelDataError } from "@/modules/model-episodes/awaiting-model-data";
import { EpisodeInitializationError } from "@/modules/model-episodes/model-episode.errors";
import { ensureActiveModelEpisode } from "@/modules/model-episodes/model-episode.service";
import {
  enqueueManualModelRecalculationInTransaction,
  nextDailyModelRefreshSlotInTransaction,
} from "./training-refresh-queue";
import { TRAINING_REFRESH_ATTEMPTS_PER_SLOT } from "./training-refresh-worker-decisions";

/** Stable, log-safe name of a failure; anything that is not a plain error name becomes generic. */
export function safeErrorType(error: unknown): string {
  const name = error instanceof Error ? error.name : "UnknownError";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(name) ? name : "TrainingRefreshError";
}

/**
 * An `error` event becomes a letter to the owner. A person whose data cannot start a model yet is a
 * normal wait that the next slot tries again, so it is only noted, with the reason.
 */
export function logTrainingRefreshFailure(
  job: Readonly<{ requestedGeneration: number; attemptCount: number }>,
  failedStage: string | null,
  error: unknown,
): void {
  const run = { generation: job.requestedGeneration, attempt: job.attemptCount };
  if (isAwaitingModelDataError(error)) {
    logEvent("info", "training_refresh_awaiting_model_data", {
      ...run, reason: error instanceof EpisodeInitializationError ? error.reason : "no-active-episode",
    });
    return;
  }
  logEvent("error", "training_refresh_worker_failed", {
    ...run, failedStage, errorType: safeErrorType(error), ...errorDiagnosticFields(error),
  });
}

/**
 * Park the job until the next daily slot when more retries cannot help: the profile still lacks
 * data, or every attempt of this slot has failed. New source changes keep the same slot, and a
 * manual recalculation wakes it immediately. Returns false when the caller should retry instead.
 */
export async function parkUntilNextSlot(
  lease: Readonly<{ profileId: number; leaseToken: string; attemptCount: number }>,
  error: unknown,
): Promise<boolean> {
  const awaitingData = isAwaitingModelDataError(error);
  if (!awaitingData && lease.attemptCount < TRAINING_REFRESH_ATTEMPTS_PER_SLOT) return false;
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
          "lastProgressStage" = ${awaitingData ? "awaiting-model-data" : "retry-wait"},
          "lastProgressAt" = clock_timestamp(),
          "updatedAt" = clock_timestamp()
      WHERE "profileId" = ${lease.profileId}
        AND "leaseToken" = ${lease.leaseToken}
        AND "leaseUntil" > clock_timestamp()
    `;
  }, { maxWait: 10_000, timeout: 15_000 });
  if (!awaitingData) {
    logEvent("error", "training_refresh_gave_up_until_next_slot", {
      profileId: lease.profileId, attempts: lease.attemptCount, errorType: safeErrorType(error),
    });
  }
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
