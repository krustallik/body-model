import { calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import { RESISTANCE } from "./training.constants";

/**
 * Bodyweight exercises need a weight to count load. Version 1 asks for at least
 * one weigh-in within 14 days before or after the session (a day-distance of 14
 * or less). Without one the session can still be finished, but the body-weight
 * figures are not shown. Frozen: a different window is a new version.
 */
export const BODYWEIGHT_WEIGH_IN_GATE_VERSION = "bodyweight-weigh-in-gate-v1" as const;
export const BODYWEIGHT_WEIGH_IN_WINDOW_DAYS = 14;

/** True when a session has at least one logged set on a bodyweight exercise. */
export function sessionHasBodyweightSets(
  exercises: ReadonlyArray<{ resistanceType: string; setCount: number }>,
): boolean {
  return exercises.some((exercise) => exercise.resistanceType === RESISTANCE.BODYWEIGHT && exercise.setCount > 0);
}

/** Inclusive window of local dates that can satisfy the gate for one session date. */
export function bodyweightWeighInWindow(sessionDate: string): { from: string; to: string } {
  const day = calendarDayIndex(sessionDate);
  const toDate = (index: number) => new Date(index * 86_400_000).toISOString().slice(0, 10);
  return { from: toDate(day - BODYWEIGHT_WEIGH_IN_WINDOW_DAYS), to: toDate(day + BODYWEIGHT_WEIGH_IN_WINDOW_DAYS) };
}

/** True when at least one weigh-in date lies within the window of the session date. */
export function hasWeighInWithinWindow(sessionDate: string, weighInDates: readonly string[]): boolean {
  const day = calendarDayIndex(sessionDate);
  return weighInDates.some((date) => Math.abs(calendarDayIndex(date) - day) <= BODYWEIGHT_WEIGH_IN_WINDOW_DAYS);
}
