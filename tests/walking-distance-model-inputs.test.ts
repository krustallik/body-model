import { describe, expect, it } from "vitest";
import {
  applyWalkingDistanceToModelSources,
  deviceWornStepperStepsByDate,
  modelWalkingDistanceKm,
  withWalkingDistanceSettings,
} from "@/modules/model-episodes/walking-distance-model-inputs";

const steps = new Map<string, number | null>([["2026-12-09", 10_000], ["2026-12-10", 10_000]]);
const days = [
  { date: "2026-12-09", walkingDistanceKm: 7.5 },
  { date: "2026-12-10", walkingDistanceKm: null },
];
const snapshots = [{ date: "2026-12-09", walkingDistanceKm: 7.5 }];
const intervals = [
  { date: "2026-12-09", metric: "walking-distance-km" as const },
  { date: "2026-12-09", metric: "steps" as const },
];
const sources = { days, snapshots, activityIntervals: intervals };
const noStepper = new Map<string, number>();

describe("walking distance in the model", () => {
  it("returns the same objects while the switch is on and there is no step length", () => {
    const result = applyWalkingDistanceToModelSources(sources, {
      settings: { useMeasuredDistance: true, stepLengthCm: null }, stepsByDate: steps, deviceWornStepperStepsByDate: noStepper,
    });
    expect(result).toBe(sources);
  });

  it("ignores synced distance when the switch is off and falls back to the estimate", () => {
    const result = applyWalkingDistanceToModelSources(sources, {
      settings: { useMeasuredDistance: false, stepLengthCm: 80 }, stepsByDate: steps,
      deviceWornStepperStepsByDate: new Map([["2026-12-10", 2_000]]),
    });
    expect(result.days).toEqual([
      { date: "2026-12-09", walkingDistanceKm: 8 },
      { date: "2026-12-10", walkingDistanceKm: 6.72 },
    ]);
    expect(result.snapshots[0].walkingDistanceKm).toBeNull();
    expect(result.activityIntervals).toEqual([{ date: "2026-12-09", metric: "steps" }]);
  });

  it("without a step length, switching distance off just leaves no distance", () => {
    const result = applyWalkingDistanceToModelSources(sources, {
      settings: { useMeasuredDistance: false, stepLengthCm: null }, stepsByDate: steps, deviceWornStepperStepsByDate: noStepper,
    });
    expect(result.days.map((day) => day.walkingDistanceKm)).toEqual([null, null]);
  });

  it("keeps measured distance and leaves a day with measured intervals alone when the switch is on", () => {
    const result = applyWalkingDistanceToModelSources(
      { days: [{ date: "2026-12-09", walkingDistanceKm: null }, { date: "2026-12-10", walkingDistanceKm: 5 }], snapshots: [], activityIntervals: [{ date: "2026-12-09", metric: "walking-distance-km" as const }] },
      { settings: { useMeasuredDistance: true, stepLengthCm: 80 }, stepsByDate: steps, deviceWornStepperStepsByDate: noStepper },
    );
    expect(result.days.map((day) => day.walkingDistanceKm)).toEqual([null, 5]);
  });

  it("sums only declared device-worn stepper steps", () => {
    expect(deviceWornStepperStepsByDate([
      { manualDeviceWorn: true, manualStepCount: 1_000, dailyHealthData: { date: "2026-12-10" } },
      { manualDeviceWorn: true, manualStepCount: 500, dailyHealthData: { date: "2026-12-10" } },
      { manualDeviceWorn: false, manualStepCount: 9_000, dailyHealthData: { date: "2026-12-10" } },
      { manualDeviceWorn: null, manualStepCount: 9_000, dailyHealthData: { date: "2026-12-10" } },
      { manualDeviceWorn: true, manualStepCount: null, dailyHealthData: { date: "2026-12-10" } },
    ]).get("2026-12-10")).toBe(1_500);
  });

  it("drops the steps column from the days it hands to the model", () => {
    const result = withWalkingDistanceSettings(
      { days: [{ date: "2026-12-10", walkingDistanceKm: null, steps: 10_000 }], snapshots: [], activityIntervals: [] },
      { preferences: { walkingDistance: true }, stepLengthCm: 80 },
      [],
    );
    expect(result.days).toEqual([{ date: "2026-12-10", walkingDistanceKm: 8 }]);
  });

  it("ignores the synced walking speed when its switch is off, and keeps it otherwise", () => {
    const sources = {
      days: [{ date: "2026-12-10", walkingDistanceKm: 5, averageWalkingSpeedKmh: 4.6, steps: 9_000 }],
      snapshots: [],
      activityIntervals: [],
    };
    const off = withWalkingDistanceSettings(sources, { preferences: { walkingDistance: true, walkingSpeedSync: false }, stepLengthCm: null }, []);
    expect(off.days).toEqual([{ date: "2026-12-10", walkingDistanceKm: 5, averageWalkingSpeedKmh: null }]);
    const on = withWalkingDistanceSettings(sources, { preferences: { walkingDistance: true, walkingSpeedSync: true }, stepLengthCm: null }, []);
    expect(on.days).toEqual([{ date: "2026-12-10", walkingDistanceKm: 5, averageWalkingSpeedKmh: 4.6 }]);
    const subset = withWalkingDistanceSettings(sources, { preferences: { walkingDistance: true }, stepLengthCm: null }, []);
    expect(subset.days[0]).toMatchObject({ averageWalkingSpeedKmh: 4.6 });
  });

  it("reads a single day through the same rules", () => {
    const settings = { preferences: { walkingDistance: false }, stepLengthCm: 80 };
    expect(modelWalkingDistanceKm({ measuredKm: 7, steps: 10_000, deviceWornStepperSteps: 0, settings })).toBe(8);
    expect(modelWalkingDistanceKm({ measuredKm: 7, steps: 10_000, deviceWornStepperSteps: 0, settings: { ...settings, preferences: { walkingDistance: true } } })).toBe(7);
    expect(modelWalkingDistanceKm({ measuredKm: 7, steps: 10_000, deviceWornStepperSteps: 0, settings: { ...settings, stepLengthCm: null } })).toBeNull();
  });
});
