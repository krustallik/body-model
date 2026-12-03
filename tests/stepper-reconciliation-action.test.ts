import { beforeEach, describe, expect, it, vi } from "vitest";

const actionMocks = vi.hoisted(() => ({
  prisma: {},
  reject: vi.fn(),
  recordShadows: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: actionMocks.prisma }));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({
  rejectStepperReconciliationV1: actionMocks.reject,
}));
vi.mock("@/modules/profile/experimental-stepper-active-energy-shadow.service", () => ({
  recordExperimentalStepperActiveEnergyShadowsForWorkouts: actionMocks.recordShadows,
}));
vi.mock("@/modules/activity/active-energy-publication", () => ({
  publishActiveEnergyChangesV1: actionMocks.publish,
}));

import { rejectStepperReconciliationAndPublishV1 } from "@/modules/training/stepper-reconciliation-action.service";

describe("stepper reconciliation action service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    actionMocks.reject.mockResolvedValue([31, 44, 45]);
    actionMocks.recordShadows.mockResolvedValue(undefined);
    actionMocks.publish.mockResolvedValue(true);
  });

  it("keeps rejection, shadowing, and publication profile-scoped and ordered", async () => {
    const result = await rejectStepperReconciliationAndPublishV1({ profileId: 9, groupId: 70 });

    expect(result).toEqual({ modelPublicationStatus: "current" });
    expect(actionMocks.reject).toHaveBeenCalledExactlyOnceWith(actionMocks.prisma, { profileId: 9, groupId: 70 });
    expect(actionMocks.recordShadows).toHaveBeenCalledExactlyOnceWith({ workoutIds: [31, 44, 45], profileId: 9 });
    expect(actionMocks.publish).toHaveBeenCalledExactlyOnceWith({
      profileId: 9,
      activeEnergyCandidateScope: { strengthSessionIds: [], workoutIds: [31, 44, 45] },
    });
    expect(actionMocks.reject.mock.invocationCallOrder[0]).toBeLessThan(actionMocks.recordShadows.mock.invocationCallOrder[0]!);
    expect(actionMocks.recordShadows.mock.invocationCallOrder[0]).toBeLessThan(actionMocks.publish.mock.invocationCallOrder[0]!);
  });

  it("does not run energy follow-ups if the profile-scoped rejection fails", async () => {
    actionMocks.reject.mockRejectedValueOnce(new Error("group not found"));

    await expect(rejectStepperReconciliationAndPublishV1({ profileId: 9, groupId: 70 }))
      .rejects.toThrow("group not found");
    expect(actionMocks.recordShadows).not.toHaveBeenCalled();
    expect(actionMocks.publish).not.toHaveBeenCalled();
  });

  it("reports stale publication without hiding the persisted rejection", async () => {
    actionMocks.publish.mockResolvedValueOnce(false);

    await expect(rejectStepperReconciliationAndPublishV1({ profileId: 9, groupId: 70 }))
      .resolves.toEqual({ modelPublicationStatus: "stale" });
    expect(actionMocks.reject).toHaveBeenCalledOnce();
    expect(actionMocks.recordShadows).toHaveBeenCalledOnce();
  });
});
