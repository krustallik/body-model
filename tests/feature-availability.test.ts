import { describe, expect, it } from "vitest";
import { maskDayForPreferences } from "@/modules/days/health-preferences-mask";
import {
  resolveFeatureAvailability,
  SWITCH_PREREQUISITES,
} from "@/modules/profile/feature-availability";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  HEALTH_SYNC_PREFERENCE_KEYS,
  resolveHealthSyncPreferences,
} from "@/modules/profile/profile.preferences";

describe("resolveHealthSyncPreferences dependencies", () => {
  it("switching the sync off turns every sync-sourced switch off and keeps manual modules", () => {
    const resolved = resolveHealthSyncPreferences({ healthSyncEnabled: false });
    expect(resolved).toMatchObject({
      healthSyncEnabled: false,
      watchForStrengthTraining: false,
      stepperSync: false,
      heartRate: false,
      restingHeartRate: false,
      sleepDuration: false,
      sleepPhases: false,
      walkingDistance: false,
      weightTracking: true,
      nutritionTracking: true,
      trainingTracking: true,
      workTracking: true,
    });
  });

  it("restores the stored choices when the sync is switched back on", () => {
    const stored = { healthSyncEnabled: false, sleepDuration: true, heartRate: false, restingHeartRate: true };
    expect(resolveHealthSyncPreferences(stored)).toMatchObject({ sleepDuration: false, restingHeartRate: false });
    expect(resolveHealthSyncPreferences({ ...stored, healthSyncEnabled: true }))
      .toMatchObject({ sleepDuration: true, heartRate: false, restingHeartRate: false });
  });

  it("switching training off also turns off the watch and the stepper", () => {
    expect(resolveHealthSyncPreferences({ trainingTracking: false }))
      .toMatchObject({ watchForStrengthTraining: false, stepperSync: false, trainingTracking: false });
  });

  it("switching steps off turns off walking distance and walking speed only, keeping work independent", () => {
    expect(resolveHealthSyncPreferences({ stepsTracking: false }))
      .toMatchObject({ walkingDistance: false, walkingSpeedSync: false, stepsTracking: false, sleepDuration: true, heartRate: true, workTracking: true });
  });

  it("walking speed is its own switch: off keeps steps and distance", () => {
    expect(resolveHealthSyncPreferences({ walkingSpeedSync: false }))
      .toMatchObject({ walkingSpeedSync: false, walkingDistance: true, stepsTracking: true });
  });

  it("switching the sync off turns walking speed off with the other synced data", () => {
    expect(resolveHealthSyncPreferences({ healthSyncEnabled: false })).toMatchObject({ walkingSpeedSync: false, stepsTracking: false });
  });

  it("keeps the existing sleep-phase and resting-heart-rate rules", () => {
    expect(resolveHealthSyncPreferences({ sleepDuration: false, sleepPhases: true }))
      .toMatchObject({ sleepPhases: false });
    expect(resolveHealthSyncPreferences({ heartRate: false, restingHeartRate: true }))
      .toMatchObject({ restingHeartRate: false });
  });

  it("gives back the defaults for nothing stored", () => {
    expect(resolveHealthSyncPreferences(undefined)).toEqual(HEALTH_SYNC_PREFERENCE_DEFAULTS);
  });

  it("names a prerequisite only for switches that exist", () => {
    for (const key of HEALTH_SYNC_PREFERENCE_KEYS) {
      for (const required of SWITCH_PREREQUISITES[key]) {
        expect(HEALTH_SYNC_PREFERENCE_KEYS).toContain(required);
      }
    }
  });
});

describe("resolveFeatureAvailability", () => {
  it("shows every tab by default", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences(undefined));
    expect(availability.tabs).toEqual({
      dashboard: true, history: true, diagnostics: true, profile: true,
      calorieDiary: true, training: true, bodyMap: true, forecast: true, goal: true,
    });
  });

  it("hides forecast and goal without weight tracking, and keeps the weight entries", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences({ weightTracking: false }));
    expect(availability.weight).toBe(false);
    expect(availability.bodyFat).toBe(false);
    expect(availability.tabs.forecast).toBe(false);
    expect(availability.tabs.goal).toBe(false);
    expect(availability.tabs.history).toBe(true);
  });

  it("with sync off and weight on, keeps forecast, goal and model, and hides the synced tabs", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences({ healthSyncEnabled: false }));
    expect(availability.tabs.forecast).toBe(true);
    expect(availability.tabs.goal).toBe(true);
    expect(availability.tabs.diagnostics).toBe(true);
    expect(availability.tabs.dashboard).toBe(true);
    expect(availability.tabs.history).toBe(true);
    const weightOff = resolveFeatureAvailability(resolveHealthSyncPreferences({ healthSyncEnabled: false, weightTracking: false, trainingTracking: false }));
    expect(weightOff.tabs.dashboard).toBe(true);
    expect(weightOff.tabs.history).toBe(true);
    expect(weightOff.tabs.diagnostics).toBe(false);
    expect(weightOff.tabs.forecast).toBe(false);
  });

  it("hides the body map with training, since steps alone do not fill it", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences({ trainingTracking: false }));
    expect(availability.tabs.training).toBe(false);
    expect(availability.tabs.bodyMap).toBe(false);
    expect(availability.steps).toBe(true);
  });

  it("hides the diary with nutrition tracking off", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences({ nutritionTracking: false }));
    expect(availability.nutrition).toBe(false);
    expect(availability.tabs.calorieDiary).toBe(false);
  });

  it("turns steps, sleep and heart rate off with the sync", () => {
    const availability = resolveFeatureAvailability(resolveHealthSyncPreferences({ healthSyncEnabled: false }));
    expect(availability).toMatchObject({ sync: false, steps: false, sleep: false, heartRate: false, weight: true, nutrition: true });
  });
});

describe("maskDayForPreferences steps", () => {
  const day = {
    steps: 8200, averageWalkingSpeedKmh: 4.1, walkingDistanceKm: 6.2, weightKg: 80,
  } as unknown as Parameters<typeof maskDayForPreferences>[0];

  it("hides steps and walking speed when the steps switch is off", () => {
    const masked = maskDayForPreferences(day, resolveHealthSyncPreferences({ stepsTracking: false }));
    expect(masked.steps).toBeNull();
    expect(masked.averageWalkingSpeedKmh).toBeNull();
    expect(masked.walkingDistanceKm).toBeNull();
    expect(masked.weightKg).toBe(80);
  });

  it("hides only the speed when the walking speed switch is off", () => {
    const masked = maskDayForPreferences(day, resolveHealthSyncPreferences({ walkingSpeedSync: false }));
    expect(masked.averageWalkingSpeedKmh).toBeNull();
    expect(masked.steps).toBe(8200);
    expect(masked.walkingDistanceKm).toBe(6.2);
  });

  it("keeps the speed for callers that pass a subset without the walking speed switch", () => {
    const subset = { heartRate: true, restingHeartRate: true, sleepDuration: true, sleepPhases: true, walkingDistance: true } as Parameters<typeof maskDayForPreferences>[1];
    expect(maskDayForPreferences(day, subset).averageWalkingSpeedKmh).toBe(4.1);
  });

  it("keeps steps for callers that pass only the masking subset", () => {
    const subset = { heartRate: true, restingHeartRate: true, sleepDuration: true, sleepPhases: true, walkingDistance: true } as Parameters<typeof maskDayForPreferences>[1];
    const masked = maskDayForPreferences(day, subset);
    expect(masked.steps).toBe(8200);
  });
});

describe("body fat switch", () => {
  it("is on by default, and off hides body fat without touching weight", () => {
    expect(resolveFeatureAvailability(resolveHealthSyncPreferences(undefined)).bodyFat).toBe(true);
    const off = resolveHealthSyncPreferences({ bodyFatTracking: false });
    expect(off).toMatchObject({ bodyFatTracking: false, weightTracking: true });
    const availability = resolveFeatureAvailability(off);
    expect(availability).toMatchObject({ bodyFat: false, weight: true });
    expect(availability.tabs).toMatchObject({ forecast: true, goal: true, diagnostics: true });
  });

  it("weight off takes body fat with it, and the stored choice comes back with the weight", () => {
    expect(resolveHealthSyncPreferences({ weightTracking: false })).toMatchObject({ bodyFatTracking: false });
    expect(resolveFeatureAvailability(resolveHealthSyncPreferences({ weightTracking: false, bodyFatTracking: true })).bodyFat).toBe(false);
  });
});

describe("workTracking switch", () => {
  it("is completely independent of phone sync, steps, and training", () => {
    const syncAndStepsOff = resolveHealthSyncPreferences({
      healthSyncEnabled: false,
      stepsTracking: false,
      trainingTracking: false,
    });
    expect(syncAndStepsOff.workTracking).toBe(true);
    expect(resolveFeatureAvailability(syncAndStepsOff).work).toBe(true);

    const workOff = resolveHealthSyncPreferences({ workTracking: false });
    expect(workOff.workTracking).toBe(false);
    expect(workOff.stepsTracking).toBe(true);
    expect(workOff.trainingTracking).toBe(true);
    expect(resolveFeatureAvailability(workOff).work).toBe(false);
  });
});
