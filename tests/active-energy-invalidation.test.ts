import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const lifecycleMocks = vi.hoisted(() => ({
  lockProfile: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    lockProfile = lifecycleMocks.lockProfile;
    invalidate = lifecycleMocks.invalidate;
  },
}));

import {
  invalidateActiveEnergySourcesInTransactionV1,
  invalidateStepperMassDependenciesInTransactionV1,
  invalidateWorkoutEnergyInTransactionV1,
  stepperWorkoutDependsOnChangedWeightDatesV1,
} from "@/modules/activity/active-energy-invalidation";

function mockTx(overrides: {
  episodes?: Array<{ startDate: string; timezone: string; active: boolean; deactivatedAt: Date | null }>;
  workouts?: Array<{ id: number; startAt: Date; endAt: Date }>;
  dailyWeights?: Array<{ date: string }>;
  sampleWeights?: Array<{ timestamp: Date }>;
  aliasRows?: Array<{ eventId: number }>;
} = {}) {
  const tx = {
    modelEpisode: {
      findMany: vi.fn().mockResolvedValue(overrides.episodes ?? [
        { startDate: "2026-08-01", timezone: "Europe/Bratislava", active: true, deactivatedAt: null },
      ]),
    },
    workout: {
      findMany: vi.fn().mockResolvedValue(overrides.workouts ?? []),
    },
    dailyHealthData: {
      findMany: vi.fn().mockResolvedValue(overrides.dailyWeights ?? []),
    },
    healthMetricSample: {
      findMany: vi.fn().mockResolvedValue(overrides.sampleWeights ?? []),
    },
    activeEnergyCanonicalEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    activeEnergyEventAlias: {
      findMany: vi.fn().mockResolvedValue(overrides.aliasRows ?? []),
    },
  };
  return tx as unknown as Prisma.TransactionClient & typeof tx;
}

describe("stepperWorkoutDependsOnChangedWeightDatesV1", () => {
  it("skips invalidation when an unchanged same-day or closer weight already exists", () => {
    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-15",
      changedDates: ["2026-12-22"],
      existingObservedDates: ["2026-12-15", "2026-12-22"],
    })).toBe(false);

    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-18",
      changedDates: ["2026-12-22"],
      existingObservedDates: ["2026-12-20", "2026-12-22"],
    })).toBe(false);
  });

  it("skips invalidation when an equidistant earlier weight already exists (before beats after)", () => {
    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-20",
      changedDates: ["2026-12-22"],
      existingObservedDates: ["2026-12-18", "2026-12-22"],
    })).toBe(false);
  });

  it("invalidates when the changed weight is equidistant-earlier than the existing later weight", () => {
    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-20",
      changedDates: ["2026-12-18"],
      existingObservedDates: ["2026-12-22"],
    })).toBe(true);
  });

  it("invalidates when the changed weight is on the workout day or closer than any unchanged observation", () => {
    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-22",
      changedDates: ["2026-12-22"],
      existingObservedDates: ["2026-12-21", "2026-12-22"],
    })).toBe(true);

    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-21",
      changedDates: ["2026-12-22"],
      existingObservedDates: ["2026-12-19"],
    })).toBe(true);
  });

  it("ignores dates outside the ±7-day window and returns false for empty changed dates", () => {
    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-14",
      changedDates: ["2026-12-22"],
      existingObservedDates: [],
    })).toBe(false);

    expect(stepperWorkoutDependsOnChangedWeightDatesV1({
      workoutDate: "2026-12-15",
      changedDates: [],
      existingObservedDates: [],
    })).toBe(false);
  });
});

describe("invalidateStepperMassDependenciesInTransactionV1", () => {
  beforeEach(() => {
    lifecycleMocks.lockProfile.mockReset().mockResolvedValue(undefined);
    lifecycleMocks.invalidate.mockReset().mockResolvedValue({});
  });

  it("scopes the workout lookup by profileId and skips prior workouts that already have a closer weight", async () => {
    const tx = mockTx({
      workouts: [
        { id: 10, startAt: new Date("2026-12-15T16:00:00.000Z"), endAt: new Date("2026-12-15T16:30:00.000Z") },
        { id: 11, startAt: new Date("2026-12-20T16:00:00.000Z"), endAt: new Date("2026-12-20T16:30:00.000Z") },
      ],
      dailyWeights: [{ date: "2026-12-15" }, { date: "2026-12-22" }],
      sampleWeights: [{ timestamp: new Date("2026-12-19T07:00:00.000Z") }],
    });

    const staleFrom = await invalidateStepperMassDependenciesInTransactionV1({
      tx,
      profileId: 1,
      measurementDates: ["2026-12-22"],
    });

    expect(tx.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ profileId: 1, hiddenFromHistory: false }),
    }));
    expect(staleFrom).toBeNull();
    expect(lifecycleMocks.invalidate).not.toHaveBeenCalled();
  });

  it("invalidates only the workout whose nearest weight can actually change", async () => {
    const tx = mockTx({
      workouts: [
        { id: 10, startAt: new Date("2026-12-15T16:00:00.000Z"), endAt: new Date("2026-12-15T16:30:00.000Z") },
        { id: 12, startAt: new Date("2026-12-21T16:00:00.000Z"), endAt: new Date("2026-12-21T16:30:00.000Z") },
      ],
      dailyWeights: [{ date: "2026-12-15" }, { date: "2026-12-18" }],
      aliasRows: [{ eventId: 99 }],
    });

    const staleFrom = await invalidateStepperMassDependenciesInTransactionV1({
      tx,
      profileId: 1,
      measurementDates: [],
      measurementInstants: [new Date("2026-12-22T07:30:00.000Z")],
    });

    expect(staleFrom).toBe("2026-12-21");
    expect(lifecycleMocks.invalidate).toHaveBeenCalledWith(1, "2026-12-21");
    expect(tx.activeEnergyEventAlias.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 1, OR: [{ sourceType: "workout", sourceId: "12" }] },
    }));
    expect(tx.activeEnergyCanonicalEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [99] } },
      data: { isStale: true },
    });
  });

  it("returns null early when no dates/instants or no in-window workouts exist", async () => {
    const tx = mockTx({
      workouts: [
        { id: 10, startAt: new Date("2026-12-01T16:00:00.000Z"), endAt: new Date("2026-12-01T16:30:00.000Z") },
      ],
    });

    await expect(invalidateStepperMassDependenciesInTransactionV1({
      tx, profileId: 1, measurementDates: [],
    })).resolves.toBeNull();
    expect(tx.workout.findMany).not.toHaveBeenCalled();

    await expect(invalidateStepperMassDependenciesInTransactionV1({
      tx, profileId: 1, measurementDates: ["2026-12-22"],
    })).resolves.toBeNull();
    expect(tx.dailyHealthData.findMany).not.toHaveBeenCalled();
  });

  it("handles invalidateActiveEnergySourcesInTransactionV1 and invalidateWorkoutEnergyInTransactionV1", async () => {
    const tx = mockTx();

    await expect(invalidateActiveEnergySourcesInTransactionV1({
      tx, profileId: 1, affectedInstants: [],
    })).resolves.toBeNull();

    const staleDate = await invalidateWorkoutEnergyInTransactionV1({
      tx,
      profileId: 1,
      workoutIds: [5],
      affectedInstants: [new Date("2026-12-20T12:00:00.000Z")],
      affectedModelDates: ["2026-12-19"],
    });

    expect(staleDate).toBe("2026-12-19");
    expect(tx.activeEnergyCanonicalEvent.updateMany).toHaveBeenCalledWith({
      where: { profileId: 1, modelDate: { in: ["2026-12-20", "2026-12-19"] } },
      data: { isStale: true },
    });
    expect(lifecycleMocks.invalidate).toHaveBeenCalledWith(1, "2026-12-19");
  });
});
