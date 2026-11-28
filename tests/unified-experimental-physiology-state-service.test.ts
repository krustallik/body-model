import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    physiologyV7Lifecycle: { findUnique: vi.fn(), updateMany: vi.fn() },
    $executeRaw: vi.fn(),
    unifiedExperimentalPhysiologyStateV2: { upsert: vi.fn() },
    experimentalTransientExerciseWaterShadow: { findMany: vi.fn() },
  };
  return {
    tx,
    prisma: {
      modelEpisode: { findMany: vi.fn() },
      physiologyV7Lifecycle: { findUnique: vi.fn() },
      dailyHealthData: { findFirst: vi.fn() },
      strengthDiarySession: { findMany: vi.fn() },
      unifiedExperimentalPhysiologyStateV2: { findMany: vi.fn(), findUnique: vi.fn() },
      $transaction: vi.fn(),
    },
    loadRange: vi.fn(),
    rebuildTransient: vi.fn(),
    readSourceToken: vi.fn(),
  };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/model/unified-experimental-physiology-v1/source-loader", () => ({
  UnifiedExperimentalPhysiologySourceLoaderV1: class {
    loadRange = mocks.loadRange;
  },
}));
vi.mock("@/modules/training/experimental-transient-exercise-water-shadow.service", () => ({
  rebuildExperimentalTransientExerciseWaterV2: mocks.rebuildTransient,
  readTransientExerciseWaterSourceTokenV2: mocks.readSourceToken,
}));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    lockProfile = vi.fn();
  },
  PhysiologyV7ConcurrentSourceChangeError: class extends Error {},
}));

import {
  ProductionPublicationUnavailableError,
  childTransitions,
  rebuildUnifiedExperimentalPhysiologyStateV1,
} from "@/modules/model-episodes/unified-experimental-physiology-state.service";
import {
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
} from "@/model/unified-experimental-physiology-v1/contracts";

const boundaryAt = "2026-10-01T00:00:00.000Z";
const throughInstant = "2026-10-02T00:00:00.000Z";
const publication = {
  invalidationGeneration: 5,
  productionPublishedGeneration: 5,
  productionStaleFromDate: null,
  unifiedPublicationBlockedFromDate: null,
  unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  unifiedRolloutEpoch: 0,
  unifiedPublishedRolloutEpoch: null,
  updatedAt: new Date("2026-10-01T01:00:00.000Z"),
};

function sourceDay(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-10-01",
    modelEpisodeId: 9,
    boundaryAt,
    dailyHealthData: null,
    productionDailyState: null,
    workouts: [],
    diarySessions: [],
    childModelRevisions: { episodePartition: "partition-v2" },
    childOutputs: {
      slowTissue: null,
      glycogen: null,
      glycogenWater: null,
      transientWater: [],
      relativeMuscle: { daily: null, cumulative: null },
    },
    transientWaterBoundaries: [{ episodeId: 9, modelDate: "2026-10-01", boundaryInstant: boundaryAt }],
    ...overrides,
  } as never;
}

function prepare() {
  vi.clearAllMocks();
  const tx = mocks.tx;
  mocks.prisma.modelEpisode.findMany.mockResolvedValue([{
    id: 9,
    startDate: "2026-10-01",
    timezone: "UTC",
    active: true,
    deactivatedAt: null,
  }]);
  mocks.prisma.physiologyV7Lifecycle.findUnique
    .mockResolvedValueOnce(publication)
    .mockResolvedValueOnce(publication);
  mocks.prisma.dailyHealthData.findFirst.mockResolvedValue({ date: "2026-10-01" });
  mocks.prisma.strengthDiarySession.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedExperimentalPhysiologyStateV2.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedExperimentalPhysiologyStateV2.findUnique.mockResolvedValue(null);
  tx.physiologyV7Lifecycle.findUnique.mockResolvedValue(publication);
  tx.physiologyV7Lifecycle.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.$executeRaw.mockResolvedValue(1);
  mocks.tx.unifiedExperimentalPhysiologyStateV2.upsert.mockResolvedValue({});
  tx.experimentalTransientExerciseWaterShadow.findMany.mockResolvedValue([]);
  mocks.prisma.$transaction.mockImplementation(async (callback: (transaction: typeof mocks.tx) => Promise<unknown>) => callback(mocks.tx));
  mocks.loadRange.mockResolvedValue({
    fromInstant: boundaryAt,
    throughInstant,
    days: [sourceDay()],
  });
  mocks.rebuildTransient.mockResolvedValue({ earliestModelDate: null, latestModelDate: null, sourceToken: "transient-token" });
  mocks.readSourceToken.mockResolvedValue("transient-token");
}

describe("Unified V2 rebuild publication", () => {
  beforeEach(prepare);

  it("uses only production physical glycogen for V4, keeps relative state diagnostic, and derives water at 2.7x", () => {
    const day = sourceDay({
      productionDailyState: { status: "complete", glycogenKg: 0.4, deltaGlycogenKg: 0.2 },
      episodeInitialGlycogenKg: 0.9,
      episodeBaselineCarbIntakeG: 220,
      childOutputs: {
        slowTissue: null,
        glycogen: { result: { state: { relativeDeviationKg: -17 }, netGlycogenDeltaKg: -0.4 } },
        glycogenWater: { result: { estimatedGlycogenWaterDeltaKg: 3.9, lowerBoundKg: 3, upperBoundKg: 4 } },
        transientWater: [],
        relativeMuscle: { daily: null, cumulative: null },
      },
    });
    const child = childTransitions(day, null, UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION);
    expect(child.glycogen).toMatchObject({
      availability: "available", relativeDeviationKg: { point: -17 },
      dailyDeltaKg: { point: 0.2 }, physicalKg: 0.4,
      physicalProvenance: "production-daily-model-state",
    });
    expect(child.glycogenWater).toMatchObject({
      availability: "available", deltaKg: { point: 0.54 },
      physicalKg: 1.08, provenance: "physical-glycogen-water-v4-2p7",
    });

    const explicitZero = childTransitions(sourceDay({
      productionDailyState: { status: "complete", glycogenKg: 0, deltaGlycogenKg: -0.4 },
      episodeInitialGlycogenKg: 0.9,
      episodeBaselineCarbIntakeG: 220,
    }), null, UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION);
    expect(explicitZero.glycogen).toMatchObject({
      physicalAvailability: "available", physicalKg: 0, explicitPhysicalZero: true,
    });
    expect(explicitZero.glycogenWater).toMatchObject({ physicalKg: 0, deltaKg: { point: -1.08 } });
  });

  it("blocks episode fallback when current production glycogen is null", () => {
    const child = childTransitions(sourceDay({
      productionDailyState: { status: "complete", glycogenKg: null, deltaGlycogenKg: null },
      episodeInitialGlycogenKg: 0.9,
      episodeBaselineCarbIntakeG: 220,
    }), null, UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION);
    expect(child.glycogen).toMatchObject({
      availability: "unavailable", physicalAvailability: "blocked", physicalKg: null,
      physicalProvenance: "current-production-null",
    });
    expect(child.glycogenWater).toMatchObject({ availability: "unavailable", physicalKg: null, deltaKg: null });
  });

  it("maps distinct daily and episode-cumulative diagnostics with source-specific provenance", () => {
    const day = sourceDay({
      childOutputs: {
        slowTissue: null,
        glycogen: null,
        glycogenWater: null,
        transientWater: [],
        relativeMuscle: {
          daily: { id: 41, updatedAt: boundaryAt, sourceFingerprint: "daily-source", modelRevision: "experimental-skeletal-muscle-delta-v2", result: {
            contractVersion: "experimental-skeletal-muscle-delta-v2", availability: "available", estimatedSkeletalMuscleDeltaKg: 0.025,
            support: { status: "outside-supported-domain" },
          } },
          cumulative: { id: 42, updatedAt: boundaryAt, sourceFingerprint: "cumulative-source", modelRevision: "experimental-cessation-detraining-v2", result: {
            contractVersion: "experimental-cessation-detraining-v2", availability: "available", state: { absoluteSkeletalMuscleKg: null, relativeCumulativeDeltaKg: 0.18 },
          } },
        },
      },
    });

    const relativeMuscle = childTransitions(day, null).relativeMuscle;
    expect(relativeMuscle).toEqual({
      availability: "available",
      dailyTrainingSignalKg: 0.025,
      cumulativeDiagnosticKg: 0.18,
      supportStatus: "outside-supported-domain",
      authoritativeUse: "forbidden",
      reason: "relative diagnostic only; never added to body mass",
      dailySignalProvenance: "experimental-skeletal-muscle-delta-v2",
      cumulativeProvenance: "experimental-cessation-detraining-v2",
    });

    const unavailable = childTransitions(sourceDay({
      childOutputs: {
        slowTissue: null, glycogen: null, glycogenWater: null, transientWater: [],
        relativeMuscle: { daily: null, cumulative: { id: 43, updatedAt: boundaryAt, sourceFingerprint: "missing", modelRevision: "experimental-cessation-detraining-v2", result: {
          contractVersion: "experimental-cessation-detraining-v2", availability: "unavailable",
          state: { absoluteSkeletalMuscleKg: null, relativeCumulativeDeltaKg: null },
        } } },
      },
    }), null).relativeMuscle;
    expect(unavailable.availability).toBe("unavailable");
    expect(unavailable.cumulativeDiagnosticKg).toBeNull();
    expect(unavailable.dailyTrainingSignalKg).toBeNull();
    expect(unavailable.dailySignalProvenance).toBe("unavailable");
    expect(unavailable.cumulativeProvenance).toBe("unavailable");
  });

  it("preserves a known daily signal when the cumulative trajectory is unavailable across a gap", () => {
    const relativeMuscle = childTransitions(sourceDay({
      childOutputs: {
        slowTissue: null, glycogen: null, glycogenWater: null, transientWater: [],
        relativeMuscle: {
          daily: { id: 44, updatedAt: boundaryAt, sourceFingerprint: "daily-known", modelRevision: "experimental-skeletal-muscle-delta-v2", result: {
            contractVersion: "experimental-skeletal-muscle-delta-v2", availability: "available", estimatedSkeletalMuscleDeltaKg: 0,
          } },
          cumulative: { id: 45, updatedAt: boundaryAt, sourceFingerprint: "cumulative-gap", modelRevision: "experimental-cessation-detraining-v2", result: {
            contractVersion: "experimental-cessation-detraining-v2", availability: "unavailable", state: { relativeCumulativeDeltaKg: null },
          } },
        },
      },
    }), null).relativeMuscle;
    expect(relativeMuscle).toMatchObject({
      availability: "partial", dailyTrainingSignalKg: 0, cumulativeDiagnosticKg: null,
      dailySignalProvenance: "experimental-skeletal-muscle-delta-v2", cumulativeProvenance: "unavailable",
    });
  });

  it("replays a current production-backed range and publishes its durable candidate", async () => {
    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4 });

    expect(mocks.prisma.modelEpisode.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 4 },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
    }));
    expect(mocks.prisma.dailyHealthData.findFirst).toHaveBeenCalledWith({
      where: { profileId: 4 },
      orderBy: { date: "desc" },
      select: { date: true },
    });
    expect(mocks.rebuildTransient).toHaveBeenCalledWith(expect.objectContaining({ profileId: 4, client: mocks.prisma }));
    expect(mocks.loadRange).toHaveBeenCalledTimes(2);
    expect(mocks.tx.$executeRaw).toHaveBeenCalledOnce();
    const query = mocks.tx.$executeRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(query.sql).toContain('INSERT INTO "UnifiedExperimentalPhysiologyStateV2"');
    expect(query.sql).toContain('ON CONFLICT ("profileId", "modelEpisodeId", "date") DO UPDATE SET');
    expect(query.values.slice(0, 10)).toEqual(expect.arrayContaining([
      4, 9, "2026-10-01", UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION, "unavailable",
    ]));
    expect(JSON.parse(String(query.values[14]))).toMatchObject({ quality: "partial" });
    expect(mocks.tx.physiologyV7Lifecycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ profileId: 4, invalidationGeneration: 5, productionPublishedGeneration: 5 }),
      data: { unifiedPublishedGeneration: 5, unifiedPublishedRolloutEpoch: 0 },
    }));
  });

  it("extends the replay end date through the latest removed transient shadow date", async () => {
    const days = [1, 2, 3, 4].map((day) => {
      const date = `2026-10-0${day}`;
      return sourceDay({
        date,
        boundaryAt: `${date}T00:00:00.000Z`,
        transientWaterBoundaries: [{ episodeId: 9, modelDate: date, boundaryInstant: `${date}T00:00:00.000Z` }],
      });
    });
    mocks.loadRange.mockResolvedValue({
      fromInstant: boundaryAt,
      throughInstant: "2026-10-05T00:00:00.000Z",
      days,
    });
    mocks.rebuildTransient.mockResolvedValue({
      earliestModelDate: "2026-10-02",
      latestModelDate: "2026-10-04",
      sourceToken: "transient-token",
    });

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4 });

    expect(mocks.loadRange.mock.calls[0]?.[0]).toMatchObject({
      profileId: 4,
      fromInstant: new Date("2026-10-01T00:00:00.000Z"),
      throughInstant: new Date("2026-10-05T00:00:00.000Z"),
    });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    const query = mocks.tx.$executeRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(query.sql).toContain('INSERT INTO "UnifiedExperimentalPhysiologyStateV2"');
    expect(query.values.filter((value): value is string =>
      typeof value === "string" && /^2026-10-0[1-4]$/.test(value)))
      .toEqual(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
  });

  it("forwards progress into transient-water candidate computation", async () => {
    const onProgress = vi.fn(async () => undefined);
    mocks.rebuildTransient.mockImplementationOnce(async (input: { onProgress?: () => Promise<void> }) => {
      await input.onProgress?.();
      return { earliestModelDate: null, latestModelDate: null, sourceToken: "transient-token", impulseCount: 1 };
    });

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4, onProgress });

    expect(onProgress).toHaveBeenCalledOnce();
    expect(mocks.rebuildTransient).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 4,
      client: mocks.prisma,
      onProgress: expect.any(Function),
    }));
  });

  it("follows the active V4 lifecycle revision and epoch when an ordinary rebuild omits rollout inputs", async () => {
    const v4Publication = {
      ...publication,
      unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
      unifiedRolloutEpoch: 1,
    };
    mocks.prisma.physiologyV7Lifecycle.findUnique
      .mockReset()
      .mockResolvedValueOnce(v4Publication)
      .mockResolvedValueOnce(v4Publication);
    mocks.tx.physiologyV7Lifecycle.findUnique.mockResolvedValue(v4Publication);

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4 });

    const query = mocks.tx.$executeRaw.mock.calls[0]![0] as { values: unknown[] };
    expect(query.values[4]).toBe(UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION);
    expect(mocks.tx.physiologyV7Lifecycle.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        profileId: 4,
        invalidationGeneration: 5,
        productionPublishedGeneration: 5,
        unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        unifiedRolloutEpoch: 1,
      }),
      data: { unifiedPublishedGeneration: 5, unifiedPublishedRolloutEpoch: 1 },
    }));
  });

  it("rejects a changed absolute model-day range even when lifecycle and transient source fences are unchanged", async () => {
    const originalRange = {
      fromInstant: boundaryAt,
      throughInstant,
      days: [sourceDay()],
    };
    const changedBoundaryRange = {
      ...originalRange,
      days: [sourceDay({ boundaryAt: "2026-10-01T01:00:00.000Z" })],
    };
    mocks.loadRange.mockReset()
      .mockResolvedValueOnce(originalRange)
      .mockResolvedValueOnce(changedBoundaryRange);

    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4 })).rejects.toThrow();

    expect(mocks.prisma.physiologyV7Lifecycle.findUnique).toHaveBeenCalledTimes(2);
    expect(mocks.readSourceToken).toHaveBeenCalledTimes(1);
    // The candidate is staged inside the final transaction before its source
    // fence is re-read; the thrown fence error rolls that transaction back.
    // The externally visible publication pointer must not advance.
    expect(mocks.tx.$executeRaw).toHaveBeenCalledOnce();
    expect(mocks.tx.physiologyV7Lifecycle.updateMany).not.toHaveBeenCalled();
  });

  it("fails closed for unsupported lifecycle revisions or an explicit stale rollout epoch", async () => {
    mocks.prisma.physiologyV7Lifecycle.findUnique
      .mockReset()
      .mockResolvedValueOnce({ ...publication, unifiedTargetRevision: "unknown-revision" });
    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4 }))
      .rejects.toThrow(ProductionPublicationUnavailableError);

    const v4Publication = {
      ...publication,
      unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
      unifiedRolloutEpoch: 1,
    };
    mocks.prisma.physiologyV7Lifecycle.findUnique
      .mockReset()
      .mockResolvedValueOnce(v4Publication);
    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 4, rolloutEpoch: 0 }))
      .rejects.toThrow(ProductionPublicationUnavailableError);
    expect(mocks.rebuildTransient).not.toHaveBeenCalled();
    expect(mocks.tx.unifiedExperimentalPhysiologyStateV2.upsert).not.toHaveBeenCalled();
  });

  it("rejects reversed date ranges before reading or writing state", async () => {
    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1,
      fromDate: "2026-10-03",
      toDate: "2026-10-02",
    })).rejects.toThrow(RangeError);
    expect(mocks.prisma.modelEpisode.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.unifiedExperimentalPhysiologyStateV2.upsert).not.toHaveBeenCalled();
  });

  it("fails closed when there is no episode or production generation is stale", async () => {
    mocks.prisma.modelEpisode.findMany.mockResolvedValueOnce([]);
    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1,})).rejects.toThrow(ProductionPublicationUnavailableError);

    mocks.prisma.modelEpisode.findMany.mockResolvedValue([{
      id: 9, startDate: "2026-10-01", timezone: "UTC", active: true, deactivatedAt: null,
    }]);
    mocks.prisma.physiologyV7Lifecycle.findUnique.mockReset().mockResolvedValue({
      invalidationGeneration: 6,
      productionPublishedGeneration: 5,
      productionStaleFromDate: "2026-10-01",
    });
    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1,})).rejects.toThrow(ProductionPublicationUnavailableError);
    expect(mocks.rebuildTransient).not.toHaveBeenCalled();
    expect(mocks.tx.unifiedExperimentalPhysiologyStateV2.upsert).not.toHaveBeenCalled();
  });

  it("rejects a candidate if production generation changes while it is being built", async () => {
    mocks.prisma.physiologyV7Lifecycle.findUnique
      .mockReset()
      .mockResolvedValueOnce(publication)
      .mockResolvedValueOnce({ ...publication, invalidationGeneration: 6, productionPublishedGeneration: 5 });

    await expect(rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1,})).rejects.toThrow();
    expect(mocks.loadRange).not.toHaveBeenCalled();
    expect(mocks.tx.unifiedExperimentalPhysiologyStateV2.upsert).not.toHaveBeenCalled();
  });
});
