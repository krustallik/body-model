import type { PrismaClient } from "@prisma/client";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { MATCH_METHOD, MATCH_STATUS } from "./training.constants";
import { TrainingConcurrentMutationError } from "./training.errors";
import type { TrainingRepository } from "./training.repository";
import type { TrainingRefreshDeadlineMode } from "./training-refresh-queue";
import type { StrengthSessionDto } from "./training.types";

/** The "strength training from watch" switch; on unless the person turned it off. */
export async function isWatchMatchingEnabled(db: Pick<PrismaClient, "profile">, profileId: number): Promise<boolean> {
  const row = await db.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true } });
  return resolveHealthSyncPreferences(row?.healthSyncPreferences).watchForStrengthTraining;
}

/**
 * True when watch matching is switched off. A finished session that is still
 * waiting for a device then stops waiting and stands alone, exactly like the
 * 24-hour timeout, so the caller must not try to match it.
 */
export async function settledWithoutWatch(
  db: Pick<PrismaClient, "profile">,
  repo: Pick<TrainingRepository, "applyMatchResult">,
  session: Pick<StrengthSessionDto, "id" | "matchStatus" | "matchMethod" | "matchedWorkoutId">,
  profileId: number,
  deadlineMode: TrainingRefreshDeadlineMode,
): Promise<boolean> {
  if (await isWatchMatchingEnabled(db, profileId)) return false;
  if (session.matchStatus !== MATCH_STATUS.PENDING || session.matchedWorkoutId != null || session.matchMethod !== null) return true;
  try {
    await repo.applyMatchResult({
      profileId,
      sessionId: session.id,
      matchStatus: MATCH_STATUS.UNMATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: null,
      matchedAt: new Date(),
      expectedCurrentMatch: { matchStatus: MATCH_STATUS.PENDING, matchMethod: null, matchedWorkoutId: null },
      deadlineMode,
    });
  } catch (error) {
    if (!(error instanceof TrainingConcurrentMutationError)) throw error;
  }
  return true;
}

/** The switch was turned off: stop waiting on every finished session that still waits. */
export async function settleAllPendingMatchWaits(
  service: { expirePendingMatchWaits(profileId: number, now?: Date, timeoutMs?: number): Promise<number> },
  profileId: number,
): Promise<number> {
  let settled = 0;
  for (let round = 0; round < 20; round += 1) {
    const count = await service.expirePendingMatchWaits(profileId, new Date(), 0);
    settled += count;
    if (count === 0) break;
  }
  return settled;
}
