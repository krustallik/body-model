import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  prisma,
  afterHealthSyncMatch,
  healthSyncRepository,
  MockPrismaHealthSyncRepository,
  enqueueHealthStrengthRefreshForTraining,
  persistStepperReconciliationV1,
  publishActiveEnergyChangesV1,
} = vi.hoisted(() => {
  class MockPrismaHealthSyncRepository {
    profileId = 1;
    syncDay = vi.fn();
    pruneOlderThan = vi.fn().mockResolvedValue({ deletedDays: 0, deletedSnapshots: 0 });
  }
  const healthSyncRepository = new MockPrismaHealthSyncRepository();
  const prisma = {
    trainingRefreshJob: { findUnique: vi.fn().mockResolvedValue(null) },
    physiologyV7Lifecycle: { findUnique: vi.fn().mockResolvedValue({ productionStaleFromDate: null }) },
  };
  return {
    prisma,
    afterHealthSyncMatch: vi.fn().mockResolvedValue(true),
    enqueueHealthStrengthRefreshForTraining: vi.fn().mockResolvedValue([]),
    healthSyncRepository,
    MockPrismaHealthSyncRepository,
    persistStepperReconciliationV1: vi.fn().mockResolvedValue({ groupIds: [], affectedWorkoutIds: [], displayedSteps: null, potentialDuplication: false }),
    publishActiveEnergyChangesV1: vi.fn().mockResolvedValue(true),
  };
});

vi.mock("@/modules/training/training.service", () => ({
  trainingService: { afterHealthSyncMatch },
  enqueueHealthStrengthRefreshForTraining,
}));
vi.mock("@/modules/health/health.repository", () => ({
  PrismaHealthSyncRepository: MockPrismaHealthSyncRepository,
  healthSyncRepository,
}));
vi.mock("@/lib/db/prisma", () => ({
  prisma,
}));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({ persistStepperReconciliationV1 }));
vi.mock("@/modules/activity/active-energy-publication", () => ({ publishActiveEnergyChangesV1 }));

import { syncHealthData } from "@/modules/health/health.service";

function lifecycleMock() {
  return {
    readUnifiedPublicationBlockToken: vi.fn(async ({ sourceKey }: { sourceKey: string }) => ({ revision: 1, fromDate: sourceKey })),
    blockUnifiedPublication: vi.fn().mockResolvedValue(undefined),
    clearUnifiedPublicationBlock: vi.fn().mockResolvedValue(true),
    hasUnifiedPublicationBlocks: vi.fn().mockResolvedValue(false),
    readUnifiedPublicationFence: vi.fn().mockResolvedValue({ invalidationGeneration: 1, updatedAt: "2026-09-23T00:00:00.000Z" }),
    restoreUnifiedPublicationBlocksIfCurrent: vi.fn().mockResolvedValue(false),
  };
}

describe("health sync write path never replays the model inline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    afterHealthSyncMatch.mockResolvedValue(true);
    prisma.trainingRefreshJob.findUnique.mockResolvedValue(null);
    prisma.physiologyV7Lifecycle.findUnique.mockResolvedValue({ productionStaleFromDate: null });
    healthSyncRepository.syncDay.mockImplementation(async (day: { date: string }) => ({
      date: day.date,
      action: "created" as const,
    }));
    healthSyncRepository.pruneOlderThan.mockResolvedValue({ deletedDays: 0, deletedSnapshots: 0 });
    persistStepperReconciliationV1.mockResolvedValue({
      groupIds: [], affectedWorkoutIds: [], displayedSteps: null, potentialDuplication: false,
    });
    enqueueHealthStrengthRefreshForTraining.mockResolvedValue([]);
  });

  it("queues weight and strength evidence to Training and reports the model stale without publishing", async () => {
    healthSyncRepository.syncDay.mockResolvedValueOnce({
      date: "2026-09-23", action: "updated", weightSourceChanged: true,
      affectedStrengthSessionIds: [201], affectedStrengthSessionEventInstants: ["2026-09-23T17:45:00.000Z"],
    });
    const publicationLifecycle = lifecycleMock();

    const result = await syncHealthData({ days: [{ date: "2026-09-23" }] }, healthSyncRepository as never,
      undefined, undefined, undefined, { publicationLifecycle: publicationLifecycle as never, sourceRefreshGeneration: 71 });

    expect(enqueueHealthStrengthRefreshForTraining).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 1,
      sessionIds: [201],
      eventInstants: ["2026-09-23T17:45:00.000Z"],
      sourceRefreshGeneration: 71,
    }));
    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
    expect(result.modelPublicationStatus).toBe("stale");
  });

  it("reports a no-change sync as current without queuing Training evidence", async () => {
    const publicationLifecycle = lifecycleMock();

    const result = await syncHealthData({ days: [{ date: "2026-09-23" }] }, healthSyncRepository as never,
      undefined, undefined, undefined, { publicationLifecycle: publicationLifecycle as never });

    expect(enqueueHealthStrengthRefreshForTraining).not.toHaveBeenCalled();
    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
    expect(result.modelPublicationStatus).toBe("current");
  });

  it("does not report a no-change sync as current while the shared production candidate is stale", async () => {
    prisma.physiologyV7Lifecycle.findUnique.mockResolvedValue({ productionStaleFromDate: "2026-09-22" });
    const publicationLifecycle = lifecycleMock();

    const result = await syncHealthData({ days: [{ date: "2026-09-23" }] }, healthSyncRepository as never,
      undefined, undefined, undefined, { publicationLifecycle: publicationLifecycle as never });

    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
    expect(result.modelPublicationStatus).toBe("stale");
  });

  it("keeps publication deferred after source persistence when the caller defers dependent refresh", async () => {
    healthSyncRepository.syncDay.mockResolvedValueOnce({
      date: "2026-09-23", action: "updated", affectedWorkoutIds: [502],
    });

    const result = await syncHealthData({ days: [{ date: "2026-09-23" }] }, healthSyncRepository as never,
      undefined, undefined, undefined, { deferDependentRefresh: true });

    expect(result.dates).toEqual([{ date: "2026-09-23", action: "updated" }]);
    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
  });

  it("keeps the model stale when Health matching reports failed publication dependencies", async () => {
    afterHealthSyncMatch.mockResolvedValueOnce(false);
    const publicationLifecycle = lifecycleMock();

    const result = await syncHealthData({ days: [{ date: "2026-09-21" }] }, healthSyncRepository as never,
      undefined, undefined, undefined, { publicationLifecycle: publicationLifecycle as never });

    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
    expect(result.modelPublicationStatus).toBe("stale");
  });

  it("does not replay Relative Muscle or glycogen suffixes for a multi-day backfill", async () => {
    healthSyncRepository.syncDay.mockImplementation(async (day: { date: string }) => ({
      date: day.date, action: "created" as const, weightSourceChanged: true,
    }));
    const publicationLifecycle = lifecycleMock();

    const result = await syncHealthData({
      days: [{ date: "2026-09-21" }, { date: "2026-09-22" }, { date: "2026-09-23" }],
    }, healthSyncRepository as never, undefined, undefined, undefined, { publicationLifecycle: publicationLifecycle as never });

    expect(enqueueHealthStrengthRefreshForTraining).toHaveBeenCalledTimes(1);
    expect(enqueueHealthStrengthRefreshForTraining).toHaveBeenCalledWith(expect.objectContaining({
      dates: expect.arrayContaining([
        expect.objectContaining({ date: "2026-09-21", weightSourceChanged: true }),
        expect.objectContaining({ date: "2026-09-23", weightSourceChanged: true }),
      ]),
    }));
    expect(publishActiveEnergyChangesV1).not.toHaveBeenCalled();
    expect(result.modelPublicationStatus).toBe("stale");
  });
});
