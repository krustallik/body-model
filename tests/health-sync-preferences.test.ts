import { describe, expect, it } from "vitest";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  HEALTH_SYNC_PREFERENCE_KEYS,
  resolveHealthSyncPreferences,
} from "@/modules/profile/profile.preferences";

describe("resolveHealthSyncPreferences", () => {
  it("turns everything on when nothing usable is stored", () => {
    for (const stored of [undefined, null, "x", 5, [], {}]) {
      expect(resolveHealthSyncPreferences(stored)).toEqual(HEALTH_SYNC_PREFERENCE_DEFAULTS);
    }
  });

  it("ignores the keys older versions stored and keeps the switches that still exist", () => {
    const legacy = {
      weight: false, bodyFatPercent: false, calories: false, protein: false, fat: false, carbs: false,
      steps: false, walkingSpeed: false, trainingMinutes: false,
      walkingDistance: false, restingHeartRate: false, watchForStrengthTraining: false, sleepDuration: true,
    };
    const resolved = resolveHealthSyncPreferences(legacy);
    expect(Object.keys(resolved).sort()).toEqual([...HEALTH_SYNC_PREFERENCE_KEYS].sort());
    expect(resolved).toEqual({
      healthSyncEnabled: true, weightTracking: true, bodyFatTracking: true, stepsTracking: true, nutritionTracking: true, trainingTracking: true, workTracking: true,
      watchForStrengthTraining: false, stepperSync: true, heartRate: true, restingHeartRate: false,
      sleepDuration: true, sleepPhases: true, walkingDistance: false, walkingSpeedSync: true,
    });
  });

  it("falls back to the default for values that are not booleans", () => {
    expect(resolveHealthSyncPreferences({ restingHeartRate: "no", sleepDuration: 0 }))
      .toEqual({ ...HEALTH_SYNC_PREFERENCE_DEFAULTS });
  });

  it("never reports resting heart rate on while heart rate is off", () => {
    expect(resolveHealthSyncPreferences({ heartRate: false, restingHeartRate: true }))
      .toMatchObject({ heartRate: false, restingHeartRate: false });
    expect(resolveHealthSyncPreferences({ heartRate: true, restingHeartRate: false }))
      .toMatchObject({ heartRate: true, restingHeartRate: false });
    expect(resolveHealthSyncPreferences({ heartRate: true, restingHeartRate: true }))
      .toMatchObject({ heartRate: true, restingHeartRate: true });
    // Stored resting heart rate comes back once heart rate is switched on again.
    expect(resolveHealthSyncPreferences({ heartRate: false })).toMatchObject({ heartRate: false, restingHeartRate: false });
  });

  it("never reports sleep phases on while sleep duration is off", () => {
    expect(resolveHealthSyncPreferences({ sleepDuration: false, sleepPhases: true }))
      .toMatchObject({ sleepDuration: false, sleepPhases: false });
    expect(resolveHealthSyncPreferences({ sleepDuration: true, sleepPhases: false }))
      .toMatchObject({ sleepDuration: true, sleepPhases: false });
  });
});
