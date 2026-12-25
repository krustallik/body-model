import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ repositoryConstructor: vi.fn(), getActive: vi.fn(), status: vi.fn(), evidence: vi.fn(), recovery: vi.fn(), build: vi.fn(), unsaved: vi.fn(), awaitingV4: vi.fn() }));
const fence = vi.hoisted(() => ({ read: vi.fn(), pending: vi.fn(), changed: vi.fn(), owns: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/modules/model-episodes/model-episode.repository", () => ({ ModelEpisodeRepository: class { constructor(...args: unknown[]) { dependencies.repositoryConstructor(...args); } getActive = dependencies.getActive; status = dependencies.status; } }));
vi.mock("@/modules/model-diagnostics/model-diagnostics.repository", () => ({
  ModelDiagnosticsRepository: class { loadEvidence = dependencies.evidence; },
  loadUnsavedWorkoutsSummary: (...args: unknown[]) => dependencies.unsaved(...args),
}));
vi.mock("@/modules/model-recovery/model-recovery.repository", () => ({ ModelRecoveryRepository: class { latestStatus = dependencies.recovery; } }));
vi.mock("@/modules/model-episodes/unified-v4-publication", () => ({ isAwaitingUnifiedV4: dependencies.awaitingV4 }));
vi.mock("@/modules/model-diagnostics/model-diagnostics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/model-diagnostics/model-diagnostics")>();
  return { ...actual, buildDiagnosticsDto: dependencies.build };
});
vi.mock("@/modules/training/training-refresh-queue", () => ({
  readTrainingRefreshVisibilityFence: fence.read,
  isTrainingRefreshPending: fence.pending,

  isTrainingRefreshRunning: fence.pending,
  trainingRefreshFenceChanged: fence.changed,
  trainingRefreshWorkerOwnsGeneration: fence.owns,
}));

import { getModelDiagnostics } from "@/modules/model-diagnostics/model-diagnostics.service";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";

describe("getModelDiagnostics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dependencies.build.mockReturnValue({ ok: true });
    dependencies.recovery.mockResolvedValue(null);
    dependencies.unsaved.mockResolvedValue(null);
    dependencies.awaitingV4.mockResolvedValue(false);
    fence.read.mockResolvedValue(null);
    fence.pending.mockReturnValue(false);
    fence.changed.mockResolvedValue(false);
    fence.owns.mockResolvedValue(false);
  });

  it("passes the workouts recorded after the saved model's last day to the view", async () => {
    const summary = { count: 2, activeEnergyKcal: 540, fromDate: "2026-08-26" };
    dependencies.getActive.mockResolvedValue({ id: 2, profileId: 1, startDate: "2026-08-20", latestModeledDate: "2026-08-25" });
    dependencies.status.mockResolvedValue({ episodeId: 2, productionCurrent: false, productionDirtyFromDate: "2026-08-26", latestModeledDate: "2026-08-25" });
    dependencies.unsaved.mockResolvedValue(summary);
    await getModelDiagnostics(1);
    expect(dependencies.unsaved).toHaveBeenCalledWith(expect.anything(), { profileId: 1, afterDate: "2026-08-25" });
    expect(dependencies.build).toHaveBeenCalledWith(expect.objectContaining({ unsavedWorkouts: summary }));
  });

  it("tells the view when the profile still waits for the version the forecast starts from", async () => {
    dependencies.getActive.mockResolvedValue({ id: 2, profileId: 1, startDate: "2026-08-20", latestModeledDate: "2026-08-25" });
    dependencies.status.mockResolvedValue({ episodeId: 2, productionCurrent: true, productionDirtyFromDate: null, latestModeledDate: "2026-08-25" });
    dependencies.awaitingV4.mockResolvedValue(true);
    await getModelDiagnostics(1);
    expect(dependencies.build).toHaveBeenCalledWith(expect.objectContaining({ forecastVersionPending: true }));
  });

  it("throws when no active episode exists", async () => {
    dependencies.getActive.mockResolvedValue(null);
    await expect(getModelDiagnostics(1)).rejects.toBeInstanceOf(NoActiveModelEpisodeError);
  });

  it("throws when the selected episode disappears before status projection", async () => {
    dependencies.getActive.mockResolvedValue({ id: 2 });
    dependencies.status.mockResolvedValue(null);
    await expect(getModelDiagnostics(1)).rejects.toBeInstanceOf(NoActiveModelEpisodeError);
  });

  it("uses an inclusive 28-day calendar window and composes read-only sources", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-01-01", latestModeledDate: "2026-08-25" };
    const status = { episodeId: 2, productionCurrent: true, productionDirtyFromDate: null, latestModeledDate: "2026-08-25" };
    const evidence = { modeledDayCount: 28 };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);
    dependencies.evidence.mockResolvedValue(evidence);
    dependencies.recovery.mockResolvedValue({ status: "recovered" });
    expect(await getModelDiagnostics(1)).toEqual({ ok: true });
    expect(dependencies.repositoryConstructor).toHaveBeenCalledWith(1, {}, expect.any(Function));
    expect(dependencies.evidence).toHaveBeenCalledWith({ episodeId: 2, profileId: 1, historyStartDate: "2026-01-01", recentFromDate: "2026-07-29", recentToDate: "2026-08-25", latestModeledDate: "2026-08-25" });
    expect(dependencies.build).toHaveBeenCalledWith({ episode, status, evidence, windowStartDate: "2026-07-29", recovery: { status: "recovered" }, unsavedWorkouts: null, forecastVersionPending: false });
  });

  it("does not count source evidence from before a short episode", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-08-20", latestModeledDate: "2026-08-25" };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue({ episodeId: 2, productionCurrent: true, productionDirtyFromDate: null, latestModeledDate: "2026-08-25" });
    dependencies.evidence.mockResolvedValue({ modeledDayCount: 6 });
    await getModelDiagnostics(1);
    expect(dependencies.evidence).toHaveBeenCalledWith({ episodeId: 2, profileId: 1, historyStartDate: "2026-08-20", recentFromDate: "2026-08-20", recentToDate: "2026-08-25", latestModeledDate: "2026-08-25" });
  });

  it("returns zero recent evidence before any modeled date", async () => {
    const episode = { id: 2, startDate: "2026-08-20", latestModeledDate: null };
    const status = { episodeId: 2, productionCurrent: true, productionDirtyFromDate: null, latestModeledDate: null };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);
    await getModelDiagnostics(1);
    expect(dependencies.evidence).not.toHaveBeenCalled();
    expect(dependencies.build).toHaveBeenCalledWith(expect.objectContaining({
      windowStartDate: null,
      evidence: { modeledDayCount: 0, completeDayCount: 0, incompleteDayCount: 0, observedNutritionDayCount: 0, recordedNutritionDayCount: 0, imputedNutritionDayCount: 0, unresolvedNutritionDayCount: 0, weightObservationCount: 0, fullHistoryWeightObservationCount: 0 },
    }));
  });

  it("bounds all current diagnostics evidence to the production stale cutoff", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-01-01", latestModeledDate: "2026-10-15" };
    const status = {
      episodeId: 2,
      productionCurrent: false,
      productionDirtyFromDate: "2026-10-10",
      latestModeledDate: "2026-10-09",
    };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);
    dependencies.evidence.mockResolvedValue({ modeledDayCount: 9, completeDayCount: 9 });

    await getModelDiagnostics(1);

    expect(dependencies.evidence).toHaveBeenCalledWith({ episodeId: 2, profileId: 1, historyStartDate: "2026-01-01", recentFromDate: "2026-09-12", recentToDate: "2026-10-09", latestModeledDate: "2026-10-09" });
    expect(dependencies.build).toHaveBeenCalledWith(expect.objectContaining({
      episode,
      status,
      evidence: { modeledDayCount: 9, completeDayCount: 9 },
      windowStartDate: "2026-09-12",
    }));
  });

  it("ends the recent evidence window at the latest complete current date", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-01-01", latestModeledDate: "2026-10-15" };
    const status = {
      episodeId: 2,
      productionCurrent: false,
      productionDirtyFromDate: "2026-10-10",
      latestModeledDate: "2026-10-08",
    };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);
    dependencies.evidence.mockResolvedValue({ modeledDayCount: 27 });

    await getModelDiagnostics(1);

    expect(dependencies.evidence).toHaveBeenCalledWith({ episodeId: 2, profileId: 1, historyStartDate: "2026-01-01", recentFromDate: "2026-09-11", recentToDate: "2026-10-08", latestModeledDate: "2026-10-08" });
  });

  it("returns empty evidence when invalidation leaves no current prefix", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-01-01", latestModeledDate: "2026-10-15" };
    const status = {
      episodeId: 2,
      productionCurrent: false,
      productionDirtyFromDate: "2026-01-01",
      latestModeledDate: null,
    };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);

    await getModelDiagnostics(1);

    expect(dependencies.evidence).not.toHaveBeenCalled();
    expect(dependencies.build).toHaveBeenCalledWith(expect.objectContaining({
      episode,
      status,
      windowStartDate: null,
      evidence: {
        modeledDayCount: 0, completeDayCount: 0, incompleteDayCount: 0,
        observedNutritionDayCount: 0, recordedNutritionDayCount: 0, imputedNutritionDayCount: 0,
        unresolvedNutritionDayCount: 0, weightObservationCount: 0, fullHistoryWeightObservationCount: 0,
      },
    }));
  });

  it("shows the recalculated date range again once production is current", async () => {
    const episode = { id: 2, profileId: 1, startDate: "2026-01-01", latestModeledDate: "2026-10-15" };
    const status = {
      episodeId: 2,
      productionCurrent: true,
      productionDirtyFromDate: null,
      latestModeledDate: "2026-10-15",
    };
    dependencies.getActive.mockResolvedValue(episode);
    dependencies.status.mockResolvedValue(status);
    dependencies.evidence.mockResolvedValue({ modeledDayCount: 28 });

    await getModelDiagnostics(1);

    expect(dependencies.evidence).toHaveBeenCalledWith({ episodeId: 2, profileId: 1, historyStartDate: "2026-01-01", recentFromDate: "2026-09-18", recentToDate: "2026-10-15", latestModeledDate: "2026-10-15" });
  });
});
