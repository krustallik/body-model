/**
 * Switches a person can change. Weight and body fat are switches of what is shown, not
 * of what is stored: both stay available as manual entries, and nutrition and training are their own modules.
 *
 * Stored values are the person's choices. The effective values returned by
 * `resolveHealthSyncPreferences` apply the dependencies: a module switched off
 * takes its synced fields with it, while the stored choice is kept, so switching
 * the module back on restores it. Keys stored by older versions (and trainingMinutes)
 * are ignored when read.
 */
export const HEALTH_SYNC_PREFERENCE_DEFAULTS = {
  healthSyncEnabled: true,
  weightTracking: true,
  bodyFatTracking: true,
  stepsTracking: true,
  nutritionTracking: true,
  trainingTracking: true,
  workTracking: true,
  watchForStrengthTraining: true,
  stepperSync: true,
  heartRate: true,
  restingHeartRate: true,
  sleepDuration: true,
  sleepPhases: true,
  walkingDistance: true,
  walkingSpeedSync: true,
} as const;

export type HealthSyncPreferences = Record<keyof typeof HEALTH_SYNC_PREFERENCE_DEFAULTS, boolean>;
export type HealthSyncPreferenceKey = keyof HealthSyncPreferences;

export const HEALTH_SYNC_PREFERENCE_KEYS = Object.keys(HEALTH_SYNC_PREFERENCE_DEFAULTS) as HealthSyncPreferenceKey[];

/** Switches whose data comes from the phone sync. Off when the sync is off. */
const SYNC_SOURCED_KEYS = [
  "stepsTracking",
  "watchForStrengthTraining",
  "stepperSync",
  "heartRate",
  "restingHeartRate",
  "sleepDuration",
  "sleepPhases",
  "walkingDistance",
  "walkingSpeedSync",
] as const satisfies readonly HealthSyncPreferenceKey[];

/**
 * Turns whatever is stored into the effective preferences: unknown or legacy
 * keys are dropped, missing or non-boolean values fall back to the default, and
 * the dependencies apply:
 * - sync off: every synced switch is off;
 * - weight off: body fat is off (body fat is shown next to the weight);
 * - training off: watch and stepper are off;
 * - steps off: walking distance and walking speed are off;
 * - sleep phases need sleep duration, resting heart rate needs heart rate.
 */
export function resolveHealthSyncPreferences(stored: unknown): HealthSyncPreferences {
  const source = stored !== null && typeof stored === "object" && !Array.isArray(stored)
    ? stored as Record<string, unknown>
    : {};
  const resolved = { ...HEALTH_SYNC_PREFERENCE_DEFAULTS } as HealthSyncPreferences;
  for (const key of HEALTH_SYNC_PREFERENCE_KEYS) {
    const value = source[key];
    if (typeof value === "boolean") resolved[key] = value;
  }
  if (!resolved.healthSyncEnabled) {
    for (const key of SYNC_SOURCED_KEYS) resolved[key] = false;
  }
  if (!resolved.weightTracking) resolved.bodyFatTracking = false;
  if (!resolved.trainingTracking) {
    resolved.watchForStrengthTraining = false;
    resolved.stepperSync = false;
  }
  if (!resolved.stepsTracking) {
    resolved.walkingDistance = false;
    resolved.walkingSpeedSync = false;
  }
  if (!resolved.sleepDuration) resolved.sleepPhases = false;
  if (!resolved.heartRate) resolved.restingHeartRate = false;
  return resolved;
}
