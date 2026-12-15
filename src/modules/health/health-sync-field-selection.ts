import type { HealthDayInput } from "./health.types";

/**
 * Which optional HealthSync fields a person lets in. Structurally a subset of
 * the profile preferences, so the health module does not depend on the profile
 * module. Weight, body composition, nutrition and steps are always accepted
 * and are not part of it.
 */
export type HealthSyncFieldSelection = {
  heartRate: boolean;
  restingHeartRate: boolean;
  sleepDuration: boolean;
  walkingDistance: boolean;
  /** Left out by older callers; only an explicit false drops the synced speed. */
  walkingSpeedSync?: boolean;
  stepperSync: boolean;
};

export const ALL_HEALTH_SYNC_FIELDS: HealthSyncFieldSelection = {
  heartRate: true,
  restingHeartRate: true,
  sleepDuration: true,
  walkingDistance: true,
  walkingSpeedSync: true,
  stepperSync: true,
};

export function isStairClimbingWorkoutType(type: string): boolean {
  return type.trim().toLowerCase() === "stair climbing";
}

/**
 * Drops the switched-off fields from one incoming day. Sleep phases are not
 * filtered here: sleep duration is derived from the same segments, so the
 * segments stay while duration is on and phases are hidden at read time.
 */
export function applyHealthSyncFieldSelection(
  day: HealthDayInput,
  selection: HealthSyncFieldSelection | undefined,
): HealthDayInput {
  if (selection === undefined) return day;
  const next: HealthDayInput = { ...day };
  if (!selection.heartRate) delete next.bpm;
  if (!selection.restingHeartRate || !selection.heartRate) delete next.bpminpeace;
  if (!selection.sleepDuration) delete next.sleepSegments;
  if (!selection.walkingDistance) {
    delete next.walkingDistanceKm;
    delete next.walkingDistanceIntervals;
  }
  if (selection.walkingSpeedSync === false) delete next.averageWalkingSpeedKmh;
  if (!selection.stepperSync && Array.isArray(next.workouts)) {
    next.workouts = next.workouts.filter((workout) => !isStairClimbingWorkoutType(workout.type));
  }
  return next;
}
