export const HEALTH_SYNC_PREFERENCE_DEFAULTS = {
  weight: true,
  bodyFatPercent: true,
  calories: true,
  protein: true,
  fat: true,
  carbs: true,
  steps: true,
  walkingSpeed: true,
  walkingDistance: true,
  trainingMinutes: true,
  sleepDuration: true,
  restingHeartRate: true,
  watchForStrengthTraining: true,
} as const;

export type HealthSyncPreferences = Record<keyof typeof HEALTH_SYNC_PREFERENCE_DEFAULTS, boolean>;
export type HealthSyncPreferenceKey = keyof HealthSyncPreferences;

export const HEALTH_SYNC_PREFERENCE_KEYS = Object.keys(HEALTH_SYNC_PREFERENCE_DEFAULTS) as HealthSyncPreferenceKey[];
