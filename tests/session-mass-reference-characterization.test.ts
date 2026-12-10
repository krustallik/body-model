import { beforeEach, describe, expect, it, vi } from "vitest";

const repository = vi.hoisted(() => ({
  getAsOf: vi.fn(),
  loadSources: vi.fn(),
}));
const historicalEstimate = vi.hoisted(() => vi.fn());

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    getAsOf = repository.getAsOf;
    loadSources = repository.loadSources;
  },
}));

vi.mock("@/modules/model-episodes/historical-bodyweight-asof-v1", () => ({
  MAX_HISTORICAL_BODYWEIGHT_REPLAY_DAYS_V1: 365,
  calculateHistoricalBodyweightAsOfV1: historicalEstimate,
}));

import { resolveSessionHistoricalMassReferenceV1 } from "@/modules/training/session-mass-reference";
import { resolveBodyweightReferenceV2 } from "@/modules/training/bodyweight-reference-v2";

describe("session historical mass fallback characterization", () => {
  const localDate = "2026-09-24";
  const estimate = {
    status: "available",
    localDate,
    valueKg: 86.4,
    episodeId: 7,
    modelVersion: "episode-v5",
    uncertainty: { standardDeviationKg: 1.2 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    repository.getAsOf.mockResolvedValue({ id: 7, startDate: "2026-09-01" });
    repository.loadSources.mockResolvedValue({ days: [] });
    historicalEstimate.mockReturnValue(estimate);
  });

  it("uses the historical model estimate after observed mass is unavailable", async () => {
    const db = { healthMetricSample: { findMany: vi.fn().mockResolvedValue([]) } };

    await expect(resolveSessionHistoricalMassReferenceV1(
      42,
      db as never,
      localDate,
      "Europe/Bratislava",
    )).resolves.toEqual({
      status: "model-estimated",
      valueKg: 86.4,
      localDate,
      source: "bodycast-as-of-model",
      sourceId: "7",
      modelVersion: "episode-v5",
      uncertainty: { standardDeviationKg: 1.2 },
    });

    expect(repository.loadSources).toHaveBeenCalledWith(
      "2026-09-01",
      localDate,
      undefined,
      { resolveEnergyMass: false },
    );
  });

  it("returns unavailable when there is no resolver supplied with a model estimate", () => {
    expect(resolveBodyweightReferenceV2({
      localDate,
      timeZone: "Europe/Bratislava",
      observedSamples: [],
    })).toEqual({
      status: "unavailable",
      valueKg: null,
      localDate,
      source: null,
      sourceId: null,
    });
  });
});
