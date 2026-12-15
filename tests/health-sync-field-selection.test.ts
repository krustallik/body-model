import { describe, expect, it } from "vitest";
import { applyHealthSyncFieldSelection, ALL_HEALTH_SYNC_FIELDS } from "@/modules/health/health-sync-field-selection";
import type { HealthDayInput } from "@/modules/health/health.types";

const day = {
  date: "2026-12-10",
  weightKg: 80,
  steps: 9000,
  averageWalkingSpeedKmh: 4.8,
  walkingDistanceKm: 6.1,
  walkingDistanceIntervals: { starts: ["a"], ends: ["b"], values: [1] },
  bpminpeace: { values: [55] },
  sleepSegments: [{ stage: "core" }],
  workouts: [
    { type: "Stair Climbing", startAt: "2026-12-10T10:00:00Z", endAt: "2026-12-10T10:30:00Z" },
    { type: "Traditional Strength Training", startAt: "2026-12-10T12:00:00Z", endAt: "2026-12-10T13:00:00Z" },
  ],
} as unknown as HealthDayInput;

describe("applyHealthSyncFieldSelection", () => {
  it("returns the day untouched when everything is on or no selection is given", () => {
    expect(applyHealthSyncFieldSelection(day, ALL_HEALTH_SYNC_FIELDS)).toEqual(day);
    expect(applyHealthSyncFieldSelection(day, undefined)).toBe(day);
  });

  it("drops switched-off optional fields and keeps the mandatory ones", () => {
    const filtered = applyHealthSyncFieldSelection(day, {
      heartRate: false, restingHeartRate: false, sleepDuration: false, walkingDistance: false, stepperSync: false,
    });
    expect(filtered).not.toHaveProperty("bpm");
    expect(filtered).not.toHaveProperty("bpminpeace");
    expect(filtered).not.toHaveProperty("sleepSegments");
    expect(filtered).not.toHaveProperty("walkingDistanceKm");
    expect(filtered).not.toHaveProperty("walkingDistanceIntervals");
    expect(filtered.workouts?.map((workout) => workout.type)).toEqual(["Traditional Strength Training"]);
    expect(filtered).toMatchObject({ weightKg: 80, steps: 9000, averageWalkingSpeedKmh: 4.8 });
    expect(day.workouts).toHaveLength(2);
  });

  it("drops the synced walking speed only when its switch is explicitly off", () => {
    expect(applyHealthSyncFieldSelection(day, { ...ALL_HEALTH_SYNC_FIELDS, walkingSpeedSync: false }))
      .not.toHaveProperty("averageWalkingSpeedKmh");
    expect(applyHealthSyncFieldSelection(day, { ...ALL_HEALTH_SYNC_FIELDS, walkingSpeedSync: false }))
      .toMatchObject({ walkingDistanceKm: 6.1, steps: 9000 });
    const { walkingSpeedSync: _omitted, ...withoutSpeedSwitch } = ALL_HEALTH_SYNC_FIELDS;
    expect(applyHealthSyncFieldSelection(day, withoutSpeedSwitch)).toMatchObject({ averageWalkingSpeedKmh: 4.8 });
  });

  it("switches each field independently", () => {
    const onlyHeartRateOff = applyHealthSyncFieldSelection(day, { ...ALL_HEALTH_SYNC_FIELDS, restingHeartRate: false });
    expect(onlyHeartRateOff).not.toHaveProperty("bpminpeace");
    expect(onlyHeartRateOff).toHaveProperty("sleepSegments");
    expect(onlyHeartRateOff.workouts).toHaveLength(2);
  });
});
