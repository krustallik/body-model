import { describe, expect, it, vi } from "vitest";
import {
  listDatesDependingOnHeartRateSamples,
  snapshotChangesModelInputs,
} from "@/modules/health/health-sync-change-detection";

const date = "2026-08-21";
const timezone = "Europe/Bratislava";
const afterDayEnd = new Date("2026-08-21T22:00:00.000Z");
const beforeDayEnd = new Date("2026-08-21T21:59:59.000Z");
const counters = { steps: 9000, walkingDistanceKm: 6.5 };

function changes(overrides: Partial<Parameters<typeof snapshotChangesModelInputs>[0]>) {
  return snapshotChangesModelInputs({
    date, timezone,
    next: { ...counters, weightKg: 70.5 },
    previous: { ...counters, timestamp: afterDayEnd },
    previousWeightKg: 70.5,
    ...overrides,
  });
}

describe("snapshotChangesModelInputs", () => {
  it("treats a repeated reading of a closed day as unchanged", () => {
    expect(changes({})).toBe(false);
  });

  it("treats a missing weight and missing counters as unchanged", () => {
    expect(changes({ next: { steps: null, walkingDistanceKm: null, weightKg: null }, previous: null })).toBe(false);
  });

  it("detects a new weight, also when it is the first one for the date", () => {
    expect(changes({ next: { ...counters, weightKg: 70.6 } })).toBe(true);
    expect(changes({ previousWeightKg: null })).toBe(true);
  });

  it("detects changed or first counters", () => {
    expect(changes({ next: { ...counters, steps: 9001, weightKg: null } })).toBe(true);
    expect(changes({ next: { ...counters, walkingDistanceKm: 6.6, weightKg: null } })).toBe(true);
    expect(changes({ previous: null })).toBe(true);
  });

  it("keeps an equal reading as new coverage until a reading closes the local day", () => {
    expect(changes({ previous: { ...counters, timestamp: beforeDayEnd } })).toBe(true);
  });
});

describe("listDatesDependingOnHeartRateSamples", () => {
  function client(workouts: unknown[], sessions: unknown[] = []) {
    return {
      workout: { findMany: vi.fn().mockResolvedValue(workouts) },
      strengthDiarySession: { findMany: vi.fn().mockResolvedValue(sessions) },
      modelEpisode: {
        findMany: vi.fn().mockResolvedValue([{ startDate: "2026-08-01", timezone, active: true }]),
      },
    };
  }
  const workout = {
    startAt: new Date("2026-08-21T16:00:00.000Z"),
    endAt: new Date("2026-08-21T17:00:00.000Z"),
    dailyHealthData: { date },
  };

  it("does not query when nothing was inserted", async () => {
    const database = client([workout]);
    await expect(listDatesDependingOnHeartRateSamples(database as never, 1, []))
      .resolves.toEqual({ modelDates: [], sourceDates: [] });
    expect(database.workout.findMany).not.toHaveBeenCalled();
  });

  it("ignores samples outside every workout and session", async () => {
    await expect(listDatesDependingOnHeartRateSamples(client([workout]) as never, 1, [
      { timestamp: new Date("2026-08-21T12:00:00.000Z"), date },
      { timestamp: new Date("2026-08-21T20:00:00.000Z"), date },
    ])).resolves.toEqual({ modelDates: [], sourceDates: [] });
  });

  it("returns the workout date, not the date of the stored packet day", async () => {
    await expect(listDatesDependingOnHeartRateSamples(client([workout]) as never, 1, [
      { timestamp: new Date("2026-08-21T16:30:00.000Z"), date: "2026-08-19" },
    ])).resolves.toEqual({ modelDates: [date], sourceDates: ["2026-08-19"] });
  });

  it("covers a completed session without a matched workout", async () => {
    const session = {
      webStartedAt: new Date("2026-08-22T08:00:00.000Z"),
      webEndedAt: new Date("2026-08-22T09:00:00.000Z"),
    };
    await expect(listDatesDependingOnHeartRateSamples(client([], [session]) as never, 1, [
      { timestamp: new Date("2026-08-22T08:15:00.000Z"), date: "2026-08-22" },
    ])).resolves.toEqual({ modelDates: ["2026-08-22"], sourceDates: ["2026-08-22"] });
  });
});
