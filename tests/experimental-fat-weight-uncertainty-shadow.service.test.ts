import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => {
  const persisted: unknown[] = [];
  const tx = {
    experimentalFatWeightUncertaintyShadow: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async (args: { create: unknown }) => { persisted.push(args.create); }),
    },
  };
  const mocks = {
    dailyModelState: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    dailyHealthData: {
      findMany: vi.fn(),
    },
    fatWeightShadowV1Result: {
      findUnique: vi.fn(),
    },
    experimentalFatWeightUncertaintyShadow: {
      findUnique: vi.fn(),
    },
    readUnifiedSourceFenceV1: vi.fn(async () => ({ profileId: 1 })),
    persistUnifiedShadowCandidateV1: vi.fn(async (input: { persist: (client: typeof tx) => Promise<boolean> }) =>
      input.persist(tx)),
    persisted,
  };
  return { mocks };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: mocks }));
vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  readUnifiedSourceFenceV1: mocks.readUnifiedSourceFenceV1,
  persistUnifiedShadowCandidateV1: mocks.persistUnifiedShadowCandidateV1,
}));

import { rebuildExperimentalFatWeightUncertaintyV1 } from "@/modules/model-episodes/experimental-fat-weight-uncertainty-shadow.service";

describe("experimental fat/weight uncertainty shadow profile isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.persisted.length = 0;
    mocks.dailyModelState.findFirst
      .mockResolvedValueOnce({
        episodeId: 20,
        episode: { initialFatMassKg: 20, initialLeanTissueKg: 60, startDate: "2033-04-01" },
      })
      .mockResolvedValueOnce(null);
    mocks.dailyModelState.findMany.mockResolvedValue([{ date: "2033-04-01", energyBalanceKcal: 0 }]);
    mocks.dailyHealthData.findMany.mockImplementation(async ({ where }: { where: { profileId?: number } }) => {
      const observations = [
        { profileId: 1, date: "2033-04-01", weightKg: 80, bodyFatPercent: { toNumber: () => 20 } },
        { profileId: 2, date: "2033-04-01", weightKg: 95, bodyFatPercent: { toNumber: () => 35 } },
      ];
      return where.profileId === undefined
        ? observations
        : observations.filter((row) => row.profileId === where.profileId);
    });
  });

  it("loads health observations only for the profile whose shadow is rebuilt", async () => {
    await rebuildExperimentalFatWeightUncertaintyV1({
      profileId: 1,
      fromDate: "2033-04-01",
      toDate: "2033-04-01",
    });

    expect(mocks.dailyHealthData.findMany).toHaveBeenCalledWith({
      where: { profileId: 1, date: { gte: "2033-04-01", lte: "2033-04-01" } },
      select: { date: true, weightKg: true, bodyFatPercent: true },
    });
    expect(mocks.persisted[0]).toMatchObject({
      profileId: 1,
      result: { observation: { scaleWeightKg: 80, bodyFatPercent: 20 } },
    });
  });
});
