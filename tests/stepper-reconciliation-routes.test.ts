import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  auth: {
    getSessionPrincipal: vi.fn(),
    isTrustedOrigin: vi.fn(),
    originRejected: vi.fn(() => Response.json({ error: "origin_not_allowed" }, { status: 403 })),
  },
  prisma: {
    stepperReconciliationCandidate: { findMany: vi.fn() },
  },
  confirm: vi.fn(),
  reject: vi.fn(),
  rejectAndPublish: vi.fn(),
  activateVisibility: vi.fn(),
  recordShadow: vi.fn(),
  publishActiveEnergy: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => routeMocks.auth);
vi.mock("@/lib/db/prisma", () => ({ prisma: routeMocks.prisma }));
vi.mock("@/modules/training/stepper-reconciliation.service", () => ({
  confirmStepperReconciliationV1: routeMocks.confirm,
  rejectStepperReconciliationV1: routeMocks.reject,
}));
vi.mock("@/modules/training/stepper-reconciliation-action.service", () => ({
  rejectStepperReconciliationAndPublishV1: routeMocks.rejectAndPublish,
}));
vi.mock("@/modules/model-episodes/selection-v1-episode-ops", () => ({
  activateConfirmedReconciliationVisibilityV1: routeMocks.activateVisibility,
}));
vi.mock("@/modules/profile/experimental-stepper-active-energy-shadow.service", () => ({
  recordExperimentalStepperActiveEnergyShadowsForWorkouts: routeMocks.recordShadow,
}));
vi.mock("@/modules/activity/active-energy-publication", () => ({
  publishActiveEnergyChangesV1: routeMocks.publishActiveEnergy,
}));

import { POST as confirm } from "@/app/api/v1/training/stepper-reconciliation/confirm/route";
import { POST as reject } from "@/app/api/v1/training/stepper-reconciliation/reject/route";

const jsonRequest = (body: unknown) => new Request("http://localhost/api/v1/training/stepper-reconciliation", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("Stepper reconciliation write routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    routeMocks.auth.getSessionPrincipal.mockResolvedValue({ profileId: 1, userId: "test-user-1", method: "session" });
    routeMocks.auth.isTrustedOrigin.mockReturnValue(true);
    routeMocks.prisma.stepperReconciliationCandidate.findMany.mockResolvedValue([]);
    routeMocks.confirm.mockResolvedValue(undefined);
    routeMocks.reject.mockResolvedValue(undefined);
    routeMocks.rejectAndPublish.mockResolvedValue({ modelPublicationStatus: "current" });
    routeMocks.activateVisibility.mockResolvedValue(undefined);
    routeMocks.recordShadow.mockResolvedValue(undefined);
    routeMocks.publishActiveEnergy.mockResolvedValue(true);
  });

  it("rejects malformed confirmation input before reconciliation or visibility side effects", async () => {
    const response = await confirm(jsonRequest({ manualWorkoutId: 0, garminWorkoutId: 22 }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "validation_error",
      details: [expect.objectContaining({ path: ["manualWorkoutId"], code: "too_small" })],
    });
    expect(routeMocks.confirm).not.toHaveBeenCalled();
    expect(routeMocks.activateVisibility).not.toHaveBeenCalled();
    expect(routeMocks.recordShadow).not.toHaveBeenCalled();
    expect(routeMocks.publishActiveEnergy).not.toHaveBeenCalled();
  });

  it("confirms normally while leaving visibility activation untouched", async () => {
    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, activated: false, modelPublicationStatus: "current" });
    expect(routeMocks.confirm).toHaveBeenCalledExactlyOnceWith(routeMocks.prisma, {
      profileId: 1,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(routeMocks.activateVisibility).not.toHaveBeenCalled();
    expect(routeMocks.recordShadow).toHaveBeenCalledExactlyOnceWith({
      workoutIds: [31, 44],
      profileId: 1,
    });
    expect(routeMocks.publishActiveEnergy).toHaveBeenCalledExactlyOnceWith({
      profileId: 1,
      activeEnergyCandidateScope: { strengthSessionIds: [], workoutIds: [31, 44] },
    });
  });

  it("reports a stale model publication after a persisted confirmation", async () => {
    routeMocks.publishActiveEnergy.mockResolvedValueOnce(false);
    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, activated: false, modelPublicationStatus: "stale" });
    expect(routeMocks.confirm).toHaveBeenCalledOnce();
    expect(routeMocks.publishActiveEnergy).toHaveBeenCalledOnce();
  });

  it("runs explicitly authorized visibility activation once with the selected generation", async () => {
    const response = await confirm(jsonRequest({
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
      generationId: "reviewed-reconciliation-17",
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, activated: true, modelPublicationStatus: "current" });
    expect(routeMocks.confirm).toHaveBeenCalledExactlyOnceWith(routeMocks.prisma, {
      profileId: 1,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(routeMocks.activateVisibility).toHaveBeenCalledExactlyOnceWith({
      client: routeMocks.prisma,
      profileId: 1,
      generationId: "reviewed-reconciliation-17",
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(routeMocks.confirm.mock.invocationCallOrder[0]).toBeLessThan(
      routeMocks.activateVisibility.mock.invocationCallOrder[0]!,
    );
    expect(routeMocks.recordShadow).toHaveBeenCalledExactlyOnceWith({
      workoutIds: [31, 44],
      profileId: 1,
    });
    expect(routeMocks.publishActiveEnergy).toHaveBeenCalledExactlyOnceWith({ profileId: 1 });
  });

  it("maps an already-confirmed domain conflict and does not publish or activate", async () => {
    routeMocks.confirm.mockRejectedValueOnce(new Error("already confirmed"));

    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "already confirmed" });
    expect(routeMocks.activateVisibility).not.toHaveBeenCalled();
    expect(routeMocks.recordShadow).not.toHaveBeenCalled();
    expect(routeMocks.publishActiveEnergy).not.toHaveBeenCalled();
  });

  it("stops authorized follow-up publication when activation fails", async () => {
    routeMocks.activateVisibility.mockRejectedValueOnce(new Error("activation failed"));

    const response = await confirm(jsonRequest({
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
    }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "internal_error" });
    expect(routeMocks.confirm).toHaveBeenCalledOnce();
    expect(routeMocks.activateVisibility).toHaveBeenCalledExactlyOnceWith({
      client: routeMocks.prisma,
      profileId: 1,
      generationId: "recon-31-44",
      manualWorkoutId: 31,
      garminWorkoutId: 44,
    });
    expect(routeMocks.recordShadow).not.toHaveBeenCalled();
    expect(routeMocks.publishActiveEnergy).not.toHaveBeenCalled();
  });

  it("rejects malformed rejection input without loading or mutating a candidate group", async () => {
    const response = await reject(jsonRequest({ groupId: -4 }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "validation_error",
      details: [expect.objectContaining({ path: ["groupId"], code: "too_small" })],
    });
    expect(routeMocks.rejectAndPublish).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated rejection before calling the Training action", async () => {
    routeMocks.auth.getSessionPrincipal.mockResolvedValueOnce(null);

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
    expect(routeMocks.auth.isTrustedOrigin).not.toHaveBeenCalled();
    expect(routeMocks.rejectAndPublish).not.toHaveBeenCalled();
  });

  it("rejects an untrusted origin before calling the Training action", async () => {
    routeMocks.auth.isTrustedOrigin.mockReturnValueOnce(false);

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "origin_not_allowed" });
    expect(routeMocks.rejectAndPublish).not.toHaveBeenCalled();
  });

  it("delegates the requested profile-scoped group and never activates visibility", async () => {
    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, modelPublicationStatus: "current" });
    expect(routeMocks.rejectAndPublish).toHaveBeenCalledExactlyOnceWith({ profileId: 1, groupId: 70 });
    expect(routeMocks.activateVisibility).not.toHaveBeenCalled();
  });

  it("reports stale publication after a persisted reconciliation rejection", async () => {
    routeMocks.rejectAndPublish.mockResolvedValueOnce({ modelPublicationStatus: "stale" });

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, modelPublicationStatus: "stale" });
    expect(routeMocks.rejectAndPublish).toHaveBeenCalledExactlyOnceWith({ profileId: 1, groupId: 70 });
  });

  it("does not emit shadow or publication side effects when group rejection fails", async () => {
    routeMocks.rejectAndPublish.mockRejectedValueOnce(new Error("database write failed"));

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "internal_error" });
    expect(routeMocks.recordShadow).not.toHaveBeenCalled();
    expect(routeMocks.publishActiveEnergy).not.toHaveBeenCalled();
  });
});
