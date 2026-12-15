import { describe, expect, it } from "vitest";
import {
  HEALTH_SYNC_PREFERENCE_KEYS,
  resolveHealthSyncPreferences,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";
import { resolveFeatureAvailability, SWITCH_PREREQUISITES } from "@/modules/profile/feature-availability";
import { modelRefreshCadenceFor } from "@/modules/training/model-refresh-schedule";

// Every combination of the twelve switches: 2^12 = 4096 raw settings.
function allCombinations(): HealthSyncPreferences[] {
  const rows: HealthSyncPreferences[] = [];
  for (let mask = 0; mask < 2 ** HEALTH_SYNC_PREFERENCE_KEYS.length; mask += 1) {
    const raw = {} as Record<string, boolean>;
    HEALTH_SYNC_PREFERENCE_KEYS.forEach((key, index) => { raw[key] = Boolean(mask & (1 << index)); });
    rows.push(resolveHealthSyncPreferences(raw));
  }
  return rows;
}

describe("every combination of health-sync settings", () => {
  const rows = allCombinations();

  it("never leaves a switch on while one of its prerequisites is off", () => {
    for (const row of rows) {
      for (const key of HEALTH_SYNC_PREFERENCE_KEYS) {
        if (!row[key]) continue;
        for (const required of SWITCH_PREREQUISITES[key]) {
          expect(row[required], `${key} on without ${required}`).toBe(true);
        }
      }
    }
  });

  it("turns every sync-sourced switch off when phone sync is off", () => {
    for (const row of rows.filter((item) => !item.healthSyncEnabled)) {
      for (const key of ["stepsTracking", "watchForStrengthTraining", "stepperSync", "heartRate", "restingHeartRate", "sleepDuration", "sleepPhases", "walkingDistance"] as const) {
        expect(row[key], key).toBe(false);
      }
    }
  });

  it("derives every tab and data availability from the resolved switches", () => {
    for (const row of rows) {
      const availability = resolveFeatureAvailability(row);
      expect(availability.tabs.dashboard).toBe(true);
      expect(availability.tabs.history).toBe(true);
      expect(availability.tabs.profile).toBe(true);
      expect(availability.tabs.calorieDiary).toBe(row.nutritionTracking);
      expect(availability.tabs.training).toBe(row.trainingTracking);
      expect(availability.tabs.bodyMap).toBe(row.trainingTracking);
      expect(availability.tabs.forecast).toBe(row.weightTracking);
      expect(availability.tabs.goal).toBe(row.weightTracking);
      expect(availability.tabs.diagnostics).toBe(row.weightTracking);
      expect(availability.steps).toBe(row.healthSyncEnabled && row.stepsTracking);
    }
  });

  it("resolves a stored value to the same settings again", () => {
    for (const row of rows) {
      expect(resolveHealthSyncPreferences(row)).toEqual(row);
    }
  });

  it("uses the weekly model cadence exactly when phone sync is off", () => {
    for (const row of rows) {
      expect(modelRefreshCadenceFor(row.healthSyncEnabled)).toBe(row.healthSyncEnabled ? "daily" : "weekly");
    }
  });
});
