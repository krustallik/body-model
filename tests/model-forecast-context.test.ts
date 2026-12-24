import { beforeEach, describe, expect, it, vi } from "vitest";

const contextMocks = vi.hoisted(() => ({
  getModelStatus: vi.fn(),
  getModelHistory: vi.fn(),
  readDay: vi.fn(),
  readFence: vi.fn(),
  pending: vi.fn(),
  fenceChanged: vi.fn(),
  workerOwns: vi.fn(),
}));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {},
}));
vi.mock("@/modules/model-recovery/model-recovery.repository", () => ({
  ModelRecoveryRepository: class {},
}));
vi.mock("@/modules/model-episodes/model-episode.service", () => ({
  getModelStatus: contextMocks.getModelStatus,
  getModelHistory: contextMocks.getModelHistory,
}));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    readDay = contextMocks.readDay;
  },
}));
vi.mock("@/modules/training/training-refresh-queue", () => ({
  readTrainingRefreshVisibilityFence: contextMocks.readFence,
  isTrainingRefreshPending: contextMocks.pending,
  isTrainingRefreshRunning: (fence: { workerRunning?: boolean } | null) => fence?.workerRunning === true,
  trainingRefreshFenceChanged: contextMocks.fenceChanged,
  trainingRefreshWorkerOwnsGeneration: contextMocks.workerOwns,
}));

import { ForecastContextTrainingRefreshPendingError } from "@/modules/model-forecast/model-forecast.errors";
import { getForecastContext } from "@/modules/model-forecast/model-forecast.service";

describe("forecast context service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextMocks.readFence.mockResolvedValue(null);
    contextMocks.pending.mockReturnValue(false);
    contextMocks.fenceChanged.mockResolvedValue(false);
    contextMocks.workerOwns.mockResolvedValue(false);
    contextMocks.readDay.mockResolvedValue(null);
  });

  it("composes bounded context, local completion date, filtered observations, and localized provenance", async () => {
    contextMocks.getModelStatus.mockResolvedValue({
      latestModeledDate: "2026-09-28",
      timezone: "Europe/Bratislava",
    });
    contextMocks.getModelHistory.mockResolvedValue({
      days: [{
        date: "2026-09-28", endWeightKg: 80, filteredWeightKg: 79.6,
        fatMassKg: 16, leanTissueKg: 60, glycogenKg: 0.5,
        dataQuality: "observed", nutritionSource: "observed", missingFields: [],
        updatedAt: "private-timestamp", fatWeightShadow: 17.25, shadowFat: 17.5,
        sourceQuality: { workoutFeedObserved: true },
      }],
      unknownIntervals: [{ from: "2026-09-01", to: "2026-09-02" }],
    });
    contextMocks.readDay.mockResolvedValue({ status: "missing", result: null });
    const dailyHealthData = { findMany: vi.fn().mockResolvedValue([
      { date: "2026-09-27", weightKg: 80.4, bodyFatPercent: 101 },
      { date: "2026-09-28", weightKg: 80, bodyFatPercent: 22.1 },
      { date: "2026-09-29", weightKg: null, bodyFatPercent: 21 },
      { date: "2026-09-30", weightKg: 0, bodyFatPercent: null },
    ]) };
    const client = { dailyHealthData } as never;

    const result = await getForecastContext({
      profileId: 1,
      locale: "uk",
      now: new Date("2026-09-29T22:00:00.000Z"),
    }, client);

    expect(result.latestCompletedLocalDate).toBe("2026-09-29");
    expect(contextMocks.getModelHistory).toHaveBeenCalledWith({
      profileId: 1, from: "2026-07-31", to: "2026-09-28", limit: 60, offset: 0,
    }, client);
    expect(dailyHealthData.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 1, date: { gte: "2026-07-31", lte: expect.any(String) } },
    }));
    expect(result.history).toMatchObject([{
      date: "2026-09-28",
      modeledWeightKg: 80,
      glycogenAssociatedMassKg: 1.85,
      workoutFeedObserved: true,
    }]);
    expect(result.observedWeights).toEqual([
      { date: "2026-09-27", weightKg: 80.4, bodyFatPercent: null },
      { date: "2026-09-28", weightKg: 80, bodyFatPercent: 22.1 },
    ]);
    expect(result.unknownIntervals).toEqual([{ from: "2026-09-01", to: "2026-09-02" }]);
    expect(result.provenance.latestDay?.dataQuality?.label).toBe("Спостережено");
    expect(result.provenance.latestDay?.nutrition?.label).toBe("Харчування спостережене");
    expect(JSON.stringify(result)).not.toMatch(/updatedAt|fatWeightShadow|shadowFat|FatWeightShadow/i);
  });

  it("keeps V7 and observed-weight reads best effort while a pending generation is not running", async () => {
    contextMocks.getModelStatus.mockResolvedValue({ latestModeledDate: "2026-09-28", timezone: "UTC" });
    contextMocks.getModelHistory.mockResolvedValue({ days: [], unknownIntervals: [] });
    contextMocks.readFence.mockResolvedValue({ requestedGeneration: 5, completedGeneration: 4, workerRunning: false });
    contextMocks.pending.mockReturnValue(true);
    contextMocks.readDay.mockRejectedValue(new Error("unavailable"));
    const client = { dailyHealthData: { findMany: vi.fn().mockRejectedValue(new Error("unavailable")) } } as never;

    const result = await getForecastContext({ profileId: 1, locale: "en", now: new Date("2026-09-29T12:00:00.000Z") }, client);

    expect(result.observedWeights).toEqual([]);
    expect(result.provenance.v7Cache).toMatchObject({ tone: "unavailable" });
    expect(contextMocks.fenceChanged).toHaveBeenCalledWith(client, 1, { requestedGeneration: 5, completedGeneration: 4, workerRunning: false });
  });

  it("fails closed only while a Training worker lease is running or a fence changed", async () => {
    contextMocks.getModelStatus.mockResolvedValue({ latestModeledDate: null, timezone: "UTC" });
    contextMocks.getModelHistory.mockResolvedValue({ days: [], unknownIntervals: [] });
    contextMocks.readFence.mockResolvedValue({ requestedGeneration: 5, completedGeneration: 4, workerRunning: true });
    contextMocks.pending.mockReturnValue(true);
    const client = { dailyHealthData: { findMany: vi.fn().mockResolvedValue([]) } } as never;
    await expect(getForecastContext({ profileId: 1, locale: "en" }, client))
      .rejects.toBeInstanceOf(ForecastContextTrainingRefreshPendingError);

    contextMocks.readFence.mockResolvedValue({ requestedGeneration: 5, completedGeneration: 5, workerRunning: false });
    contextMocks.pending.mockReturnValue(false);
    contextMocks.fenceChanged.mockResolvedValue(true);
    await expect(getForecastContext({ profileId: 1, locale: "en" }, client))
      .rejects.toBeInstanceOf(ForecastContextTrainingRefreshPendingError);
  });
});
