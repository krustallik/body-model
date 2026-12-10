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

import {
  resolveSessionHistoricalMassReferenceV1,
  resolveStrengthEnergyMassReferenceV1,
} from "@/modules/training/session-mass-reference";

describe("session historical mass reference branches", () => {
  const localDate = "2026-09-24";
  const timeZone = "Europe/Bratislava";
  const unavailable = {
    status: "unavailable",
    valueKg: null,
    localDate,
    source: null,
    sourceId: null,
  } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    repository.getAsOf.mockResolvedValue({ id: 7, startDate: "2026-09-01" });
    repository.loadSources.mockResolvedValue({ days: [] });
    historicalEstimate.mockReturnValue({ status: "unavailable", valueKg: null });
  });

  it("returns unavailable when the health sample reader is missing", async () => {
    await expect(resolveSessionHistoricalMassReferenceV1(42, {} as never, localDate, timeZone))
      .resolves.toEqual(unavailable);
    expect(repository.getAsOf).not.toHaveBeenCalled();
  });

  it("fails closed when the date window cannot be formed", async () => {
    await expect(resolveSessionHistoricalMassReferenceV1(
      42,
      { healthMetricSample: { findMany: vi.fn() } } as never,
      "not-a-date",
      timeZone,
    )).resolves.toEqual({ ...unavailable, localDate: "not-a-date" });
  });

  it("fails closed when reading observed samples throws", async () => {
    const findMany = vi.fn().mockRejectedValue(new Error("database unavailable"));
    await expect(resolveSessionHistoricalMassReferenceV1(
      42,
      { healthMetricSample: { findMany } } as never,
      localDate,
      timeZone,
    )).resolves.toEqual(unavailable);
    expect(repository.getAsOf).not.toHaveBeenCalled();
  });

  it("returns a valid observed mass without loading historical model sources", async () => {
    const findMany = vi.fn().mockResolvedValue([{
      id: 12,
      timestamp: new Date("2026-09-24T10:00:00.000Z"),
      value: { toNumber: () => 82.3 },
      source: "apple-health-shortcut",
    }]);

    await expect(resolveSessionHistoricalMassReferenceV1(
      42,
      { healthMetricSample: { findMany } } as never,
      localDate,
      timeZone,
    )).resolves.toEqual({
      status: "observed",
      valueKg: 82.3,
      localDate,
      source: "apple-health-shortcut",
      sourceId: "12",
    });
    expect(repository.getAsOf).not.toHaveBeenCalled();
  });

  it("does not replay an inactive episode or one beyond the replay limit", async () => {
    const db = { healthMetricSample: { findMany: vi.fn().mockResolvedValue([]) } };

    repository.getAsOf.mockResolvedValueOnce(null);
    await expect(resolveSessionHistoricalMassReferenceV1(42, db as never, localDate, timeZone))
      .resolves.toEqual(unavailable);
    expect(repository.loadSources).not.toHaveBeenCalled();

    repository.getAsOf.mockResolvedValueOnce({ id: 8, startDate: "2025-09-23" });
    await expect(resolveSessionHistoricalMassReferenceV1(42, db as never, localDate, timeZone))
      .resolves.toEqual(unavailable);
    expect(repository.loadSources).not.toHaveBeenCalled();
  });

  it("fails closed when historical source loading throws", async () => {
    repository.loadSources.mockRejectedValue(new Error("history unavailable"));
    await expect(resolveSessionHistoricalMassReferenceV1(
      42,
      { healthMetricSample: { findMany: vi.fn().mockResolvedValue([]) } } as never,
      localDate,
      timeZone,
    )).resolves.toEqual(unavailable);
  });

  it("keeps existing Stage 02 references and resolves only an unavailable one", async () => {
    const observedStage02 = {
      reference: { status: "observed", valueKg: 80 },
      snapshotRevision: 3,
      inputFingerprint: "stage02-fingerprint",
      massResolutionIdentity: "stage02-identity",
    };
    await expect(resolveStrengthEnergyMassReferenceV1({} as never, {
      profileId: 42,
      stage02Mass: observedStage02 as never,
      localDate,
      timeZone,
    })).resolves.toBe(observedStage02);
    await expect(resolveStrengthEnergyMassReferenceV1({} as never, {
      profileId: 42,
      stage02Mass: null,
      localDate,
      timeZone,
    })).resolves.toBeNull();

    const resolved = await resolveStrengthEnergyMassReferenceV1({
      healthMetricSample: { findMany: vi.fn().mockResolvedValue([]) },
    } as never, {
      profileId: 42,
      stage02Mass: {
        reference: unavailable,
        snapshotRevision: 4,
        inputFingerprint: "stage02-unavailable",
        massResolutionIdentity: "stage02-unavailable-identity",
      } as never,
      localDate,
      timeZone,
    });
    expect(resolved).toMatchObject({
      reference: unavailable,
      snapshotRevision: 4,
    });
    expect(resolved?.inputFingerprint).not.toBe("stage02-unavailable");
  });
});
