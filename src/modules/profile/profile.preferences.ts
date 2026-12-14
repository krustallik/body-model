/**
 * HealthSync switches a person can change. Weight, body fat, calories,
 * protein, fat, carbs, steps and walking speed are always synchronised and are
 * deliberately not switches. Keys stored by older versions (those and
 * trainingMinutes) are ignored when read.
 */
export const HEALTH_SYNC_PREFERENCE_DEFAULTS = {
  watchForStrengthTraining: true,
  stepperSync: true,
  heartRate: true,
  restingHeartRate: true,
  sleepDuration: true,
  sleepPhases: true,
  walkingDistance: true,
} as const;

export type HealthSyncPreferences = Record<keyof typeof HEALTH_SYNC_PREFERENCE_DEFAULTS, boolean>;
export type HealthSyncPreferenceKey = keyof HealthSyncPreferences;

export const HEALTH_SYNC_PREFERENCE_KEYS = Object.keys(HEALTH_SYNC_PREFERENCE_DEFAULTS) as HealthSyncPreferenceKey[];

/**
 * Turns whatever is stored into the effective preferences: unknown or legacy
 * keys are dropped, missing or non-boolean values fall back to the default,
 * sleep phases can never be on while sleep duration is off, and resting heart
 * rate can never be on while heart rate is off.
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
  if (!resolved.sleepDuration) resolved.sleepPhases = false;
  if (!resolved.heartRate) resolved.restingHeartRate = false;
  return resolved;
}
