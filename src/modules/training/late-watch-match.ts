import type { PrismaClient } from "@prisma/client";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { findSessionsOfSameTime, listSessionsWithLateWatchWorkout } from "./late-watch-match.repository";
import { safeErrorType } from "./training-refresh-failure";
import type { HistoricalStrengthWorkoutDto } from "./training.types";

/**
 * Watch data can arrive later than the 24 hours a finished session waits for it. The same
 * workout would then count twice, so such sessions are matched again. Returns how many were tried.
 */
export async function matchLateWatchWorkouts(
  db: Pick<PrismaClient, "$queryRaw">,
  service: { matchLateWatchWorkout(sessionId: number, profileId: number): Promise<void> },
): Promise<number> {
  const sessions = await listSessionsWithLateWatchWorkout(db);
  for (const { profileId, sessionId } of sessions) {
    try {
      await service.matchLateWatchWorkout(sessionId, profileId);
    } catch (error) {
      logEvent("error", "training_late_watch_match_failed", {
        profileId,
        errorType: safeErrorType(error),
        ...errorDiagnosticFields(error),
      });
    }
  }
  return sessions.length;
}

/** Marks watch workouts that share their time with a diary session nobody has linked yet. */
export async function withSessionsOfSameTime(
  db: Pick<PrismaClient, "$queryRaw">,
  profileId: number,
  workouts: Promise<HistoricalStrengthWorkoutDto[]>,
): Promise<HistoricalStrengthWorkoutDto[]> {
  const rows = await workouts;
  const sessions = await findSessionsOfSameTime(
    db, profileId, rows.filter((row) => row.linkedSessionId === null).map((row) => row.workoutId),
  );
  return rows.map((row) => ({ ...row, sameTimeSessionId: sessions.get(row.workoutId) ?? null }));
}
