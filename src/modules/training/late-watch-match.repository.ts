import { Prisma, type PrismaClient } from "@prisma/client";
import { TRADITIONAL_STRENGTH_TRAINING_TYPE } from "@/modules/health/expand-training-workouts";
import { ENTRY_MODE, MATCH_METHOD, MATCH_STATUS, MATCH_THRESHOLDS, SESSION_STATUS } from "./training.constants";

type Database = Pick<PrismaClient, "$queryRaw">;

/** Same time means at least this much common time, as in the diary ↔ watch matcher. */
const MIN_OVERLAP_SECONDS = MATCH_THRESHOLDS.minOverlapMs / 1_000;
const overlapSeconds = Prisma.sql`EXTRACT(EPOCH FROM LEAST(session."webEndedAt", workout."endAt") - GREATEST(session."webStartedAt", workout."startAt"))`;
const freeStrengthWorkout = Prisma.sql`
  workout."hiddenFromHistory" = false
  AND LOWER(workout.type) = LOWER(${TRADITIONAL_STRENGTH_TRAINING_TYPE})
  AND NOT EXISTS (
    SELECT 1 FROM "StrengthDiarySession" linked
    WHERE linked."profileId" = workout."profileId" AND linked."matchedWorkoutId" = workout.id
  )`;

/**
 * Sessions that stopped waiting for the watch on their own (24 hours passed) while a workout of
 * the same time arrived later. A person's own "no match" is MANUAL and is never listed.
 */
export async function listSessionsWithLateWatchWorkout(db: Database): Promise<Array<{ profileId: number; sessionId: number }>> {
  return db.$queryRaw<Array<{ profileId: number; sessionId: number }>>`
    SELECT DISTINCT session."profileId", session.id AS "sessionId"
    FROM "StrengthDiarySession" session
    JOIN "Workout" workout ON workout."profileId" = session."profileId"
      AND workout."startAt" < session."webEndedAt" AND workout."endAt" > session."webStartedAt"
    WHERE session.status = ${SESSION_STATUS.COMPLETED}
      AND session."entryMode" = ${ENTRY_MODE.LIVE}
      AND session."matchStatus" = ${MATCH_STATUS.UNMATCHED}
      AND session."matchMethod" = ${MATCH_METHOD.AUTO}
      AND session."matchedWorkoutId" IS NULL
      AND ${freeStrengthWorkout}
      AND ${overlapSeconds} >= ${MIN_OVERLAP_SECONDS}
    ORDER BY 1, 2
    LIMIT 100`;
}

/** Diary sessions of the same time as these workouts, unless the person said they are different. */
export async function findSessionsOfSameTime(
  db: Database,
  profileId: number,
  workoutIds: readonly number[],
): Promise<Map<number, number>> {
  if (workoutIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ workoutId: number; sessionId: number }>>`
    SELECT workout.id AS "workoutId", MIN(session.id) AS "sessionId"
    FROM "Workout" workout
    JOIN "StrengthDiarySession" session ON session."profileId" = workout."profileId"
      AND workout."startAt" < session."webEndedAt" AND workout."endAt" > session."webStartedAt"
    WHERE workout."profileId" = ${profileId}
      AND workout.id IN (${Prisma.join([...workoutIds])})
      AND session.status = ${SESSION_STATUS.COMPLETED}
      AND session."matchedWorkoutId" IS NULL
      AND session."matchMethod" IS DISTINCT FROM ${MATCH_METHOD.MANUAL}
      AND ${freeStrengthWorkout}
      AND ${overlapSeconds} >= ${MIN_OVERLAP_SECONDS}
    GROUP BY workout.id`;
  return new Map(rows.map((row) => [row.workoutId, row.sessionId]));
}
