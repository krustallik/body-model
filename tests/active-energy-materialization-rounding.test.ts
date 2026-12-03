import { beforeEach, describe, expect, it, vi } from "vitest";

const { persistResolution, rmrValues } = vi.hoisted(() => ({
  persistResolution: vi.fn(),
  rmrValues: [1800.1234561, 1800.1234562, 1800.1234566] as number[],
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (work: (tx: object) => Promise<unknown>) => work({})),
    activeEnergyCanonicalEvent: { findMany: vi.fn(async () => []) },
    strengthDiarySession: { findMany: vi.fn(async () => []) },
    workout: {
      findMany: vi.fn(async () => [{ id: 42, type: "strength", matchedDiarySession: null }]),
      findFirst: vi.fn(async () => ({
        id: 42,
        type: "strength",
        sourceIdentity: "test:42",
        startAt: new Date("2026-10-01T15:00:00.000Z"),
        endAt: new Date("2026-10-01T15:30:00.000Z"),
        durationMinutes: 30,
        activeEnergyKcal: null,
        manualActiveEnergyKcal: null,
        updatedAt: new Date("2026-10-01T15:31:00.000Z"),
      })),
    },
    modelEpisode: { findMany: vi.fn(async () => [{
      id: 7,
      profileId: 1,
      startDate: "2026-01-01",
      timezone: "UTC",
      modelVersion: "test-v1",
      active: true,
      latestModeledDate: "2026-10-01",
    }]) },
    physiologyV7Lifecycle: { findUnique: vi.fn(async () => ({
      invalidationGeneration: 1,
      productionPublishedGeneration: 1,
      productionStaleFromDate: null,
    })) },
    dailyModelState: { findUnique: vi.fn(async () => ({
      id: 11,
      date: "2026-10-01",
      status: "complete",
      modelVersion: "test-v1",
      dynamicRmrKcalPerDay: rmrValues.shift()!,
      filteredWeightKg: 80,
      endWeightKg: 80,
      updatedAt: new Date("2026-10-02T00:00:00.000Z"),
    })) },
  },
}));

vi.mock("@/model/activity/workout-energy", () => ({
  canonicalizeWorkoutType: () => ({ classification: "traditional-strength-training", canonicalType: "Strength" }),
}));
vi.mock("@/model/activity/active-energy-canonical.repository", () => ({
  persistActiveEnergyCanonicalResolutionV1: persistResolution,
}));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    lockProfile = vi.fn(async () => undefined);
    assertActiveEnergyConvergenceOwner = vi.fn(async () => undefined);
  },
}));
vi.mock("@/modules/profile/profile-scope", () => ({ requireProfileId: (id: number) => id }));
vi.mock("@/modules/training/experimental-strength-energy-shadow.service", () => ({
  historicalBodyweightSourceChangeMayAffectSessionV1: vi.fn(),
  recordExperimentalStrengthEnergyShadow: vi.fn(),
  recordExperimentalStrengthEnergyShadowBySessionId: vi.fn(),
}));
vi.mock("@/modules/profile/experimental-stepper-active-energy-shadow.service", () => ({
  recordExperimentalStepperActiveEnergyShadow: vi.fn(),
}));

import { materializeActiveEnergyCandidatesV1 } from "@/modules/activity/active-energy-materialization";

describe("active-energy fallback precision", () => {
  beforeEach(() => {
    rmrValues.splice(0, rmrValues.length, 1800.1234561, 1800.1234562, 1800.1234566);
    persistResolution.mockReset().mockResolvedValue({ eventId: 1, revision: 1, current: true });
  });

  it("ignores sub-bin model noise while preserving changes across the six-decimal boundary", async () => {
    for (let i = 0; i < 3; i += 1) {
      await materializeActiveEnergyCandidatesV1(1, { candidateScope: { strengthSessionIds: [], workoutIds: [42] } });
    }

    const candidates = persistResolution.mock.calls.map(([, input]) =>
      (input as { candidates: Array<{ source: string; sourceFingerprint: string; valueKcal: number | null }> }).candidates
        .find((candidate) => candidate.source === "bodycast-strength-met-fallback"));

    expect(candidates[0]).toBeDefined();
    expect(candidates[1]).toBeDefined();
    expect(candidates[2]).toBeDefined();
    expect(candidates[1]).toEqual(candidates[0]);
    expect(candidates[2]?.sourceFingerprint).not.toBe(candidates[1]?.sourceFingerprint);
  });
});
