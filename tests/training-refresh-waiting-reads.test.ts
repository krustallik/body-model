import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

const repositories = vi.hoisted(() => ({
  getActive: vi.fn(),
  status: vi.fn(),
  loadEvidence: vi.fn(),
  latestStatus: vi.fn(),
  buildDiagnosticsDto: vi.fn(),
}));
vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    getActive = repositories.getActive;
    status = repositories.status;
  },
  createModelEpisodeRepository: () => ({
    getActive: repositories.getActive,
    status: repositories.status,
  }),
}));
vi.mock("@/modules/model-diagnostics/model-diagnostics.repository", () => ({
  ModelDiagnosticsRepository: class { loadEvidence = repositories.loadEvidence; },
  loadUnsavedWorkoutsSummary: async () => null,
}));
vi.mock("@/modules/model-recovery/model-recovery.repository", () => ({
  ModelRecoveryRepository: class { latestStatus = repositories.latestStatus; },
}));
vi.mock("@/modules/model-diagnostics/model-diagnostics", () => ({
  buildDiagnosticsDto: repositories.buildDiagnosticsDto,
  MODEL_DIAGNOSTICS_RECENT_WINDOW_DAYS: 14,
}));

import {
  isTrainingRefreshPending,
  isTrainingRefreshRunning,
  readTrainingRefreshVisibilityFence,
} from "@/modules/training/training-refresh-queue";
import {
  getModelDiagnostics,
  TrainingRefreshPendingDiagnosticsError,
} from "@/modules/model-diagnostics/model-diagnostics.service";

function clientWithJob(job: Record<string, unknown> | null) {
  return {
    trainingRefreshJob: { findUnique: vi.fn(async () => job) },
    physiologyV7Lifecycle: { count: vi.fn(async () => 0) },
  } as never;
}

const waiting = {
  requestedGeneration: 6093, completedGeneration: 6076, dirtyFromDate: "2026-09-14", dirtyToDate: null,
  leaseToken: null, leaseUntil: null,
};
const running = {
  ...waiting, leaseToken: "lease", leaseUntil: new Date(Date.now() + 60_000),
};

describe("a queued Training generation that nobody is running", () => {
  it("is pending for writers but is not running for readers", async () => {
    const fence = await readTrainingRefreshVisibilityFence(clientWithJob(waiting), 1);
    expect(isTrainingRefreshPending(fence)).toBe(true);
    expect(isTrainingRefreshRunning(fence)).toBe(false);
  });

  it("becomes running only while a live worker lease exists", async () => {
    const live = await readTrainingRefreshVisibilityFence(clientWithJob(running), 1);
    expect(isTrainingRefreshRunning(live)).toBe(true);
    const expired = await readTrainingRefreshVisibilityFence(
      clientWithJob({ ...running, leaseUntil: new Date(Date.now() - 1_000) }), 1);
    expect(isTrainingRefreshRunning(expired)).toBe(false);
  });
});

describe("diagnostics while the refresh is only waiting", () => {
  function arrange() {
    vi.clearAllMocks();
    repositories.getActive.mockResolvedValue({ id: 7, profileId: 1, startDate: "2026-09-14", latestModeledDate: "2026-12-09" });
    repositories.status.mockResolvedValue({
      productionCurrent: true, productionDirtyFromDate: null, latestModeledDate: "2026-12-09",
    });
    repositories.loadEvidence.mockResolvedValue({ modeledDayCount: 87 });
    repositories.latestStatus.mockResolvedValue({ status: "current" });
    repositories.buildDiagnosticsDto.mockReturnValue({ currentState: { status: "available" } });
  }

  it("serves the saved model instead of failing with training_refresh_pending", async () => {
    arrange();
    await expect(getModelDiagnostics(1, clientWithJob(waiting))).resolves.toEqual({
      currentState: { status: "available" },
    });
  });

  it("still fails closed while a worker is rewriting the saved rows", async () => {
    arrange();
    await expect(getModelDiagnostics(1, clientWithJob(running)))
      .rejects.toBeInstanceOf(TrainingRefreshPendingDiagnosticsError);
    expect(repositories.buildDiagnosticsDto).not.toHaveBeenCalled();
  });
});
