import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    trainingRefreshJob: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  };
  return {
    tx,
    modelEpisode: { findMany: vi.fn() },
    profile: { findMany: vi.fn(async () => []) },
    transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    lockProfile: vi.fn(),
    enqueueManual: vi.fn(),
    logEvent: vi.fn(),
  };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  modelEpisode: mocks.modelEpisode,
  profile: mocks.profile,
  $transaction: mocks.transaction,
} }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logEvent: mocks.logEvent,
}));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/model-episodes/physiology-v7-persistence.repository")>();
  return {
    ...actual,
    PhysiologyV7PersistenceRepository: class {
      lockProfile = mocks.lockProfile;
    },
  };
});
vi.mock("@/modules/training/training-refresh-queue", () => ({
  enqueueManualModelRecalculationInTransaction: mocks.enqueueManual,
  enqueueTrainingSourceChangeInTransaction: vi.fn(),
  isManualModelRecalculationGenerationPending: vi.fn(),
  readTrainingSourceChanges: vi.fn(),
  trainingRefreshWorkerOwnsGeneration: vi.fn(),
}));

import { scheduleDailyModelRecalculations } from "@/modules/training/training-refresh-worker";

describe("W-4 daily publication scheduling characterization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.modelEpisode.findMany.mockResolvedValue([
      { profileId: 65, timezone: "UTC", startDate: "2026-12-01" },
    ]);
    mocks.tx.trainingRefreshJob.findUnique.mockResolvedValue(null);
    mocks.tx.trainingRefreshJob.update.mockResolvedValue(undefined);
    mocks.enqueueManual.mockResolvedValue(1);
  });

  it("queues the full manual refresh only once the profile's daily slot is due", async () => {
    await expect(scheduleDailyModelRecalculations(new Date("2026-12-09T01:04:59.000Z"))).resolves.toBe(0);
    expect(mocks.enqueueManual).not.toHaveBeenCalled();

    await expect(scheduleDailyModelRecalculations(new Date("2026-12-09T01:05:00.000Z"))).resolves.toBe(1);
    expect(mocks.lockProfile).toHaveBeenCalledWith(65);
    expect(mocks.enqueueManual).toHaveBeenCalledWith(mocks.tx, {
      profileId: 65,
      dirtyFromDate: "2026-12-01",
    });
    expect(mocks.tx.trainingRefreshJob.update).toHaveBeenCalledWith({
      where: { profileId: 65 },
      data: { dailyRecalculationLocalDate: "2026-12-09" },
    });
  });

  it("queues a second refresh at the noon slot of a day whose midnight run is done", async () => {
    mocks.tx.trainingRefreshJob.findUnique.mockResolvedValue({
      dailyRecalculationLocalDate: "2026-12-09", leaseToken: null, leaseUntil: null,
    });
    await expect(scheduleDailyModelRecalculations(new Date("2026-12-09T13:04:59.000Z"))).resolves.toBe(0);
    await expect(scheduleDailyModelRecalculations(new Date("2026-12-09T13:05:00.000Z"))).resolves.toBe(1);
    expect(mocks.enqueueManual).toHaveBeenCalledTimes(1);
    expect(mocks.tx.trainingRefreshJob.update).toHaveBeenCalledWith({
      where: { profileId: 65 },
      data: { dailyRecalculationLocalDate: "2026120912" },
    });
  });

  it("does not enqueue a duplicate local-day slot or run during a live lease", async () => {
    const now = new Date("2026-12-09T02:00:00.000Z");
    mocks.tx.trainingRefreshJob.findUnique
      .mockResolvedValueOnce({ dailyRecalculationLocalDate: "2026-12-09", leaseToken: null, leaseUntil: null })
      .mockResolvedValueOnce({
        dailyRecalculationLocalDate: null,
        leaseToken: "live",
        leaseUntil: new Date(now.getTime() + 60_000),
      });
    mocks.modelEpisode.findMany.mockResolvedValue([
      { profileId: 65, timezone: "UTC", startDate: "2026-12-01" },
      { profileId: 66, timezone: "UTC", startDate: "2026-12-01" },
    ]);

    await expect(scheduleDailyModelRecalculations(now)).resolves.toBe(0);
    expect(mocks.enqueueManual).not.toHaveBeenCalled();
    expect(mocks.tx.trainingRefreshJob.update).not.toHaveBeenCalled();
  });
});
