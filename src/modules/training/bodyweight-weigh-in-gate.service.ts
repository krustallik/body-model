import { DEFAULT_TIME_ZONE, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { trainingService } from "./training.service";
import { bodyweightWeighInRepository } from "./bodyweight-weigh-in.repository";
import {
  bodyweightWeighInWindow,
  hasWeighInWithinWindow,
  sessionHasBodyweightSets,
} from "./bodyweight-weigh-in-gate-v1";
import { SESSION_STATUS } from "./training.constants";

/**
 * Whether a session's bodyweight-dependent figures may be shown. A session can always be
 * finished; when it has a bodyweight set and no weigh-in within 14 days, the load
 * accounting that depends on body weight is hidden instead (bodyweight-weigh-in-gate-v1).
 * Returns null when the session is not found.
 */
export async function getBodyweightWeighInStatus(
  sessionId: number,
  profileId: number,
): Promise<{ bodyweightWeighInCurrent: boolean } | null> {
  const session = await trainingService.getSession(sessionId, profileId, { readOnly: true });
  if (!session) return null;
  const exercises = session.exercises.map((exercise) => ({
    resistanceType: exercise.resistanceType,
    setCount: exercise.sets.length,
  }));
  if (session.status !== SESSION_STATUS.ACTIVE && session.status !== SESSION_STATUS.COMPLETED) return { bodyweightWeighInCurrent: true };
  if (!sessionHasBodyweightSets(exercises)) return { bodyweightWeighInCurrent: true };
  const timeZone = session.accountingTimeZone && isValidTimeZone(session.accountingTimeZone)
    ? session.accountingTimeZone
    : DEFAULT_TIME_ZONE;
  const sessionDate = session.trainingLocalDate
    ?? instantToLocalDateTime(new Date(session.webStartedAt ?? Date.now()), timeZone).date;
  const window = bodyweightWeighInWindow(sessionDate);
  const weighInDates = await bodyweightWeighInRepository.listWeighInDates(profileId, window.from, window.to);
  return { bodyweightWeighInCurrent: hasWeighInWithinWindow(sessionDate, weighInDates) };
}
