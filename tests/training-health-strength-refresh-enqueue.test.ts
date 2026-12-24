import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lockProfile: vi.fn().mockResolvedValue(undefined),
  enqueue: vi.fn().mockResolvedValue(undefined),
  listSessions: vi.fn(),
  queryRaw: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class { lockProfile = mocks.lockProfile; },
}));
vi.mock("@/modules/training/training-refresh-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/training/training-refresh-queue")>()),
  enqueueTrainingSourceChangeInTransaction: mocks.enqueue,
}));
vi.mock("@/modules/training/experimental-strength-energy-shadow.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/training/experimental-strength-energy-shadow.service")>()),
  listExperimentalStrengthEnergySessionsForWeightDate: mocks.listSessions,
}));

import { enqueueHealthStrengthRefreshForTraining } from "@/modules/training/training.service";

describe("Health strength refresh handoff to the Training queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.lockProfile.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);
    mocks.listSessions.mockResolvedValue([]);
    mocks.queryRaw.mockResolvedValue([]);
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({ $queryRaw: mocks.queryRaw }));
  });

  it("returns without a transaction when no session depends on the changed Health input", async () => {
    await expect(enqueueHealthStrengthRefreshForTraining({
      profileId: 1, dates: [{ date: "2026-09-01", weightSourceChanged: true }], sessionIds: [], eventInstants: [],
    })).resolves.toEqual([]);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("pairs each changed weight date with only its own sessions and sorts the evidence", async () => {
    mocks.listSessions.mockImplementation(async ({ date }: { date: string }) => (date === "2026-09-02" ? [9, 4] : []));
    const affected = await enqueueHealthStrengthRefreshForTraining({
      profileId: 1,
      dates: [{ date: "2026-09-02", weightSourceChanged: true }, { date: "2026-09-01", weightSourceChanged: true },
        { date: "2026-09-03" }],
      sessionIds: [7],
      eventInstants: ["2026-09-02T10:00:00.000Z", "2026-09-01T10:00:00.000Z", "2026-09-02T10:00:00.000Z"],
    });
    expect(affected).toEqual([4, 7, 9]);
    expect(mocks.lockProfile).not.toHaveBeenCalled();
    expect(mocks.enqueue).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue.mock.calls[0]?.[1]).toMatchObject({
      operationKind: "health-strength-input-refresh",
      affectedSessionIds: [7],
      oldEventInstants: ["2026-09-01T10:00:00.000Z", "2026-09-02T10:00:00.000Z"],
    });
    expect(mocks.enqueue.mock.calls[0]?.[1]).not.toHaveProperty("newSourceIdentity");
    expect(mocks.enqueue.mock.calls[1]?.[1]).toMatchObject({
      affectedSessionIds: [9, 4], oldModelDates: ["2026-09-02"], newModelDates: ["2026-09-02"],
    });
  });

  it("does not repeat identical evidence for a retried Health queue generation", async () => {
    mocks.queryRaw.mockResolvedValue([{
      affectedSessionIds: [7],
      oldEventInstants: ["2026-09-01T10:00:00.000Z"],
      newEventInstants: ["2026-09-01T10:00:00.000Z"],
      oldModelDates: [],
      newModelDates: [],
    }]);
    await enqueueHealthStrengthRefreshForTraining({
      profileId: 1, dates: [], sessionIds: [7], eventInstants: ["2026-09-01T10:00:00.000Z"], sourceRefreshGeneration: 3,
    });
    expect(mocks.lockProfile).toHaveBeenCalledWith(1);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("enqueues evidence tagged with the Health generation when none was recorded or it differs", async () => {
    mocks.queryRaw.mockResolvedValue([{
      affectedSessionIds: [8],
      oldEventInstants: null, newEventInstants: null, oldModelDates: [], newModelDates: [],
    }]);
    await enqueueHealthStrengthRefreshForTraining({
      profileId: 1, dates: [], sessionIds: [7], eventInstants: [], sourceRefreshGeneration: 3,
    });
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue.mock.calls[0]?.[1]).toMatchObject({
      affectedSessionIds: [7], newSourceIdentity: { healthSyncRefreshGeneration: 3 },
    });
  });

  it("leaves a changed weight day alone when the same generation already named its sessions", async () => {
    mocks.listSessions.mockResolvedValue([9, 4]);
    const recorded = { affectedSessionIds: [4, 9], oldEventInstants: null, newEventInstants: null, oldModelDates: ["2026-09-02"], newModelDates: ["2026-09-02"] };
    const input = { profileId: 1, dates: [{ date: "2026-09-02", weightSourceChanged: true }], sessionIds: [], eventInstants: [], sourceRefreshGeneration: 3 };
    mocks.queryRaw.mockResolvedValue([recorded]);
    expect(await enqueueHealthStrengthRefreshForTraining(input)).toEqual([4, 9]);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    mocks.queryRaw.mockResolvedValue([{ ...recorded, newModelDates: ["2026-09-03"] }]);
    await enqueueHealthStrengthRefreshForTraining(input);
    expect(mocks.enqueue.mock.calls[0]?.[1]).toMatchObject({ affectedSessionIds: [9, 4], newModelDates: ["2026-09-02"], newSourceIdentity: { healthSyncRefreshGeneration: 3 } });
  });

  it("ignores a non-positive Health generation instead of treating it as an identity", async () => {
    await enqueueHealthStrengthRefreshForTraining({
      profileId: 1, dates: [], sessionIds: [7], eventInstants: [], sourceRefreshGeneration: 0,
    });
    expect(mocks.lockProfile).not.toHaveBeenCalled();
    expect(mocks.enqueue.mock.calls[0]?.[1]).not.toHaveProperty("newSourceIdentity");
  });
});
