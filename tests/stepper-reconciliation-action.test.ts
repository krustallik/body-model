import { beforeEach, describe, expect, it, vi } from "vitest";

const actionMocks = vi.hoisted(() => ({
  prisma: {},
  reject: vi.fn(),
  confirm: vi.fn(),
  activate: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: actionMocks.prisma }));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({
  rejectStepperReconciliationV1: actionMocks.reject,
  confirmStepperReconciliationV1: actionMocks.confirm,
}));
vi.mock("@/modules/model-episodes/selection-v1-episode-ops", () => ({
  activateConfirmedReconciliationVisibilityV1: actionMocks.activate,
}));

import {
  confirmStepperReconciliationAndActivateV1,
  rejectStepperReconciliationAndPublishV1,
} from "@/modules/training/stepper-reconciliation-action.service";

describe("stepper reconciliation action service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    actionMocks.reject.mockResolvedValue([31, 44, 45]);
    actionMocks.confirm.mockResolvedValue(undefined);
    actionMocks.activate.mockResolvedValue({ applied: 1 });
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

  it("confirms profile-scoped without activating visibility when activation is not authorized", async () => {
    const result = await confirmStepperReconciliationAndActivateV1({
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });

    expect(result).toEqual({ activated: false, modelPublicationStatus: "stale" });
    expect(actionMocks.confirm).toHaveBeenCalledExactlyOnceWith(actionMocks.prisma, {
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(actionMocks.activate).not.toHaveBeenCalled();
  });

  it("runs an explicitly authorized activation once after the confirmation with the selected generation", async () => {
    const result = await confirmStepperReconciliationAndActivateV1({
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
      generationId: "reviewed-reconciliation-17",
    });

    expect(result).toEqual({ activated: true, modelPublicationStatus: "stale" });
    expect(actionMocks.activate).toHaveBeenCalledExactlyOnceWith({
      client: actionMocks.prisma,
      profileId: 9,
      generationId: "reviewed-reconciliation-17",
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(actionMocks.confirm.mock.invocationCallOrder[0]).toBeLessThan(
      actionMocks.activate.mock.invocationCallOrder[0]!,
    );
  });

  it("derives the default generation identifier from the reconciled pair", async () => {
    await confirmStepperReconciliationAndActivateV1({
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
    });

    expect(actionMocks.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      generationId: "recon-31-44",
    }));
  });

  it("does not attempt activation when the confirmation fails", async () => {
    actionMocks.confirm.mockRejectedValueOnce(new Error("already confirmed"));

    await expect(confirmStepperReconciliationAndActivateV1({
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
    })).rejects.toThrow("already confirmed");
    expect(actionMocks.activate).not.toHaveBeenCalled();
  });

  it("propagates a failed authorized activation after the confirmation", async () => {
    actionMocks.activate.mockRejectedValueOnce(new Error("activation failed"));

    await expect(confirmStepperReconciliationAndActivateV1({
      profileId: 9,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
    })).rejects.toThrow("activation failed");
    expect(actionMocks.confirm).toHaveBeenCalledOnce();
  });
});
