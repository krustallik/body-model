import { beforeEach, describe, expect, it, vi } from "vitest";

const repositories = vi.hoisted(() => ({
  getActive: vi.fn(),
  getById: vi.fn(),
  loadSources: vi.fn(),
  loadCurrentEnsemble: vi.fn(),
}));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    getActive = repositories.getActive;
    getById = repositories.getById;
    loadSources = repositories.loadSources;
  },
}));
vi.mock("@/modules/model-recovery/model-recovery.repository", () => ({
  ModelRecoveryRepository: class {
    loadCurrentEnsemble = repositories.loadCurrentEnsemble;
  },
}));

import { forecastModelEpisode } from "@/modules/model-forecast/model-forecast.service";
import { UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION } from "@/model/unified-experimental-physiology-v1/contracts";
import { persistedEpisodeFixture, sourceDay } from "./model-episode-fixtures";

const episode = persistedEpisodeFixture("2026-08-22");
const now = new Date("2026-08-24T12:00:00.000Z");
const fixedRequest = {
  horizonDays: 7,
  seed: 17,
  scenario: {
    mode: "fixed" as const,
    schedule: {
      defaultDay: {
        nutrition: { caloriesKcal: 2_200, proteinG: 170, fatG: 70, carbsG: 230 },
        outsideWorkWalkingDistanceKm: 5,
        averageWalkingSpeedKmh: 5,
        strengthTrainingMinutes: 0,
        occupation: [],
      },
    },
  },
  config: { pathCount: 16 },
};

function forecastClient(trainingRefreshJob: { findUnique: ReturnType<typeof vi.fn> }) {
  return {
    trainingRefreshJob,
    physiologyV7Lifecycle: {
      findUnique: vi.fn().mockResolvedValue({
        invalidationGeneration: 8,
        staleFromDate: null,
        productionStaleFromDate: null,
        productionPublishedGeneration: 8,
        unifiedPublishedGeneration: 8,
        unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        unifiedPublicationBlockedFromDate: null,
        unifiedRolloutEpoch: 1,
        unifiedPublishedRolloutEpoch: 1,
      }),
    },
    unifiedExperimentalPhysiologyStateV2: {
      findFirst: vi.fn(async (args: { where: { date: { lte: string } } }) => ({
        date: args.where.date.lte,
        modelRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        resultFingerprint: "a".repeat(64),
        state: {
          glycogen: { physicalAvailability: "available", physicalKg: 0.5, physicalProvenance: "production-daily-model-state" },
          glycogenWater: { physicalKg: 1.35 },
          transientWater: { levelKg: { point: 0.4 } },
        },
      })),
      findUnique: vi.fn().mockResolvedValue({
        modelRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        resultFingerprint: "a".repeat(64),
        state: {
          glycogen: { physicalAvailability: "available", physicalKg: 0.5, physicalProvenance: "production-daily-model-state" },
          glycogenWater: { physicalKg: 1.35 },
          transientWater: { levelKg: { point: 0.4 } },
        },
      }),
    },
  } as never;
}

describe("forecast Training lease boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositories.getActive.mockResolvedValue(episode);
    repositories.getById.mockResolvedValue(episode);
    repositories.loadCurrentEnsemble.mockResolvedValue(null);
    repositories.loadSources.mockResolvedValue({
      days: [sourceDay("2026-08-22"), sourceDay("2026-08-23")],
      snapshots: [],
      workIntervals: [],
    });
  });

  it("blocks forecast while the Training worker owns a live lease", async () => {
    const trainingRefreshJob = {
      findUnique: vi.fn().mockResolvedValue({
        requestedGeneration: 9,
        completedGeneration: 8,
        dirtyFromDate: "2026-08-22",
        dirtyToDate: null,
        leaseToken: "live-worker",
        leaseUntil: new Date(Date.now() + 60_000),
      }),
    };

    const result = await forecastModelEpisode(
      { profileId: 1, ...fixedRequest, now },
      forecastClient(trainingRefreshJob),
    );

    expect(result).toMatchObject({ status: "initial-state-unavailable", reasonCode: "unified-v4-not-current" });
    expect(trainingRefreshJob.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId: 1 } }));
  });
});
