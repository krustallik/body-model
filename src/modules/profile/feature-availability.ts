import type { HealthSyncPreferences } from "./profile.preferences";

/**
 * Which modules and tabs the person can see, derived from the effective
 * HealthSync preferences. Pure: no I/O and no clock. The navigation and the
 * settings page read it; the owning services read the same effective switches.
 *
 * Rules (decisions taken while the owner was unavailable; see the settings plan):
 * - Forecast and goal need weight tracking. A weight-only setup keeps the weight
 *   entries and history; it gets no forecast or goal.
 * - Body fat has its own switch under weight; without weight it is off too.
 * - Body map needs training. Steps alone do not fill it, so it is hidden.
 * - Nutrition needs its own switch; the calorie diary and its goals are hidden with it.
 */
export type FeatureAvailability = {
  /** Phone sync is the source for the synced switches. */
  sync: boolean;
  weight: boolean;
  bodyFat: boolean;
  steps: boolean;
  sleep: boolean;
  heartRate: boolean;
  nutrition: boolean;
  training: boolean;
  work: boolean;
  /** Tabs in the main navigation. */
  tabs: {
    dashboard: boolean;
    history: boolean;
    diagnostics: boolean;
    profile: true;
    calorieDiary: boolean;
    training: boolean;
    bodyMap: boolean;
    forecast: boolean;
    goal: boolean;
  };
};

export type AvailabilityPreferences = Pick<
  HealthSyncPreferences,
  "healthSyncEnabled" | "weightTracking" | "bodyFatTracking" | "stepsTracking" | "nutritionTracking" | "trainingTracking" | "sleepDuration" | "heartRate"
> & Partial<Pick<HealthSyncPreferences, "workTracking">>;

export function resolveFeatureAvailability(preferences: AvailabilityPreferences): FeatureAvailability {
  const sync = preferences.healthSyncEnabled;
  const weight = preferences.weightTracking;
  const training = preferences.trainingTracking;
  const nutrition = preferences.nutritionTracking;
  const work = preferences.workTracking ?? true;
  return {
    sync,
    weight,
    bodyFat: weight && preferences.bodyFatTracking,
    steps: sync && preferences.stepsTracking,
    sleep: sync && preferences.sleepDuration,
    heartRate: sync && preferences.heartRate,
    nutrition,
    training,
    work,
    tabs: {
      // Dashboard and history stay on: without sync they still show diary and training data.
      // Diagnostics is the model view, which runs on weight.
      dashboard: true,
      history: true,
      diagnostics: weight,
      profile: true,
      calorieDiary: nutrition,
      training,
      bodyMap: training,
      forecast: weight,
      goal: weight,
    },
  };
}

/**
 * Human-readable prerequisites of one switch, for the "?" hints. Names the
 * switches that must be on for this one to have any effect.
 */
export const SWITCH_PREREQUISITES = {
  healthSyncEnabled: [],
  weightTracking: [],
  bodyFatTracking: ["weightTracking"],
  stepsTracking: ["healthSyncEnabled"],
  nutritionTracking: [],
  trainingTracking: [],
  workTracking: [],
  watchForStrengthTraining: ["healthSyncEnabled", "trainingTracking"],
  stepperSync: ["healthSyncEnabled", "trainingTracking"],
  heartRate: ["healthSyncEnabled"],
  restingHeartRate: ["healthSyncEnabled", "heartRate"],
  sleepDuration: ["healthSyncEnabled"],
  sleepPhases: ["healthSyncEnabled", "sleepDuration"],
  walkingDistance: ["healthSyncEnabled", "stepsTracking"],
  walkingSpeedSync: ["healthSyncEnabled", "stepsTracking"],
} as const satisfies Record<keyof HealthSyncPreferences, readonly (keyof HealthSyncPreferences)[]>;
