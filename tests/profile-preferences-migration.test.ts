import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS } from "@/modules/profile/profile.preferences";

describe("HealthSync preference migration", () => {
  it("backfills existing profiles with inert defaults and keeps the column profile-owned", () => {
    const sql = readFileSync(
      "prisma/migrations/20261202130000_health_sync_preferences/migration.sql",
      "utf8",
    );
    expect(sql).toContain('ALTER TABLE "Profile"');
    expect(sql).toContain('ADD COLUMN "healthSyncPreferences" JSONB NOT NULL DEFAULT');
    // The migration is immutable and still seeds the original thirteen keys. Some of
    // them are no longer switches; the reader ignores them.
    for (const key of [
      "weight", "bodyFatPercent", "calories", "protein", "fat", "carbs", "steps", "walkingSpeed",
      "walkingDistance", "trainingMinutes", "sleepDuration", "restingHeartRate", "watchForStrengthTraining",
    ]) {
      expect(sql).toContain(`"${key}":true`);
    }
    expect(Object.values(HEALTH_SYNC_PREFERENCE_DEFAULTS).every(Boolean)).toBe(true);
    expect(sql).not.toMatch(/UPDATE\s+"(?:DailyHealthData|Workout|HealthSyncSnapshot)"/i);
  });
});
