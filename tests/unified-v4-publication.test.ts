import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ calls: [] as string[], rebuild: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/modules/model-episodes/unified-experimental-physiology-state.service", () => ({
  rebuildUnifiedExperimentalPhysiologyStateV1: mocks.rebuild,
}));

import {
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION as V3,
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION as V4,
} from "@/model/unified-experimental-physiology-v1/contracts";
import { isAwaitingUnifiedV4, publishUnifiedV4State } from "@/modules/model-episodes/unified-v4-publication";

const updateMany = vi.fn();
const count = vi.fn();
const client = { physiologyV7Lifecycle: { updateMany, count } } as unknown as PrismaClient;

describe("V4 for every profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.length = 0;
    updateMany.mockImplementation(async () => { mocks.calls.push("target"); return { count: 1 }; });
    mocks.rebuild.mockImplementation(async () => { mocks.calls.push("rebuild"); });
  });

  it("moves only a profile that is still on V3, and does it before the rebuild", async () => {
    const input = { profileId: 7, fromDate: "2041-03-20", toDate: "2041-03-30", client };
    await publishUnifiedV4State(input);
    expect(mocks.calls).toEqual(["target", "rebuild"]);
    expect(updateMany).toHaveBeenCalledWith({
      where: { profileId: 7, unifiedTargetRevision: V3, unifiedRolloutEpoch: 0 },
      data: {
        unifiedTargetRevision: V4,
        unifiedRolloutEpoch: 1,
        unifiedPublishedRolloutEpoch: null,
        unifiedPublishedGeneration: null,
      },
    });
    expect(mocks.rebuild).toHaveBeenCalledWith(input);
  });

  it("tells whether a profile is still on V3", async () => {
    count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await isAwaitingUnifiedV4(3, client)).toBe(true);
    expect(await isAwaitingUnifiedV4(3, client)).toBe(false);
    expect(count).toHaveBeenCalledWith({ where: { profileId: 3, unifiedTargetRevision: V3, unifiedRolloutEpoch: 0 } });
  });
});
