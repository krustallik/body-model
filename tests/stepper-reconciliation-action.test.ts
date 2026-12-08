import { beforeEach, describe, expect, it, vi } from "vitest";

const actionMocks = vi.hoisted(() => ({
  prisma: {},
  reject: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: actionMocks.prisma }));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({
  rejectStepperReconciliationV1: actionMocks.reject,
}));

import { rejectStepperReconciliationAndPublishV1 } from "@/modules/training/stepper-reconciliation-action.service";

describe("stepper reconciliation action service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    actionMocks.reject.mockResolvedValue([31, 44, 45]);
  });

  it("rejects profile-scoped and never replays or publishes Active Energy inline", async () => {
    const result = await rejectStepperReconciliationAndPublishV1({ profileId: 9, groupId: 70 });

    expect(result).toEqual({ modelPublicationStatus: "stale" });
    expect(actionMocks.reject).toHaveBeenCalledExactlyOnceWith(actionMocks.prisma, { profileId: 9, groupId: 70 });
  });

  it("propagates a failed profile-scoped rejection without reporting a model state", async () => {
    actionMocks.reject.mockRejectedValueOnce(new Error("group not found"));

    await expect(rejectStepperReconciliationAndPublishV1({ profileId: 9, groupId: 70 }))
      .rejects.toThrow("group not found");
  });
});
