import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  auth: {
    getSessionPrincipal: vi.fn(),
    isTrustedOrigin: vi.fn(),
    originRejected: vi.fn(() => Response.json({ error: "origin_not_allowed" }, { status: 403 })),
  },
  confirmAndActivate: vi.fn(),
  rejectAndPublish: vi.fn(),
}));

vi.mock("@/modules/auth/access", () => routeMocks.auth);
vi.mock("@/modules/training/stepper-reconciliation-action.service", () => ({
  confirmStepperReconciliationAndActivateV1: routeMocks.confirmAndActivate,
  rejectStepperReconciliationAndPublishV1: routeMocks.rejectAndPublish,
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
    routeMocks.confirmAndActivate.mockResolvedValue({ activated: false, modelPublicationStatus: "stale" });
    routeMocks.rejectAndPublish.mockResolvedValue({ modelPublicationStatus: "stale" });
  });

  it("rejects malformed confirmation input before calling the Training action", async () => {
    const response = await confirm(jsonRequest({ manualWorkoutId: 0, garminWorkoutId: 22 }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "validation_error",
      details: [expect.objectContaining({ path: ["manualWorkoutId"], code: "too_small" })],
    });
    expect(routeMocks.confirmAndActivate).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated confirmation before calling the Training action", async () => {
    routeMocks.auth.getSessionPrincipal.mockResolvedValueOnce(null);

    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
    expect(routeMocks.confirmAndActivate).not.toHaveBeenCalled();
  });

  it("rejects an untrusted origin confirmation before calling the Training action", async () => {
    routeMocks.auth.isTrustedOrigin.mockReturnValueOnce(false);

    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "origin_not_allowed" });
    expect(routeMocks.confirmAndActivate).not.toHaveBeenCalled();
  });

  it("delegates an ordinary confirmation with the session profile and reports a stale model", async () => {
    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, activated: false, modelPublicationStatus: "stale" });
    expect(routeMocks.confirmAndActivate).toHaveBeenCalledExactlyOnceWith({
      profileId: 1,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: undefined,
      generationId: undefined,
    });
  });

  it("passes an explicitly authorized activation request and generation through the Training action", async () => {
    routeMocks.confirmAndActivate.mockResolvedValueOnce({ activated: true, modelPublicationStatus: "stale" });

    const response = await confirm(jsonRequest({
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
      generationId: "reviewed-reconciliation-17",
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, activated: true, modelPublicationStatus: "stale" });
    expect(routeMocks.confirmAndActivate).toHaveBeenCalledExactlyOnceWith({
      profileId: 1,
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
      generationId: "reviewed-reconciliation-17",
    });
  });

  it("maps an already-confirmed domain conflict to a conflict response", async () => {
    routeMocks.confirmAndActivate.mockRejectedValueOnce(new Error("already confirmed"));

    const response = await confirm(jsonRequest({ manualWorkoutId: 31, garminWorkoutId: 44 }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "already confirmed" });
  });

  it("maps a failed authorized activation to a server error without leaking the message", async () => {
    routeMocks.confirmAndActivate.mockRejectedValueOnce(new Error("activation failed"));

    const response = await confirm(jsonRequest({
      manualWorkoutId: 31,
      garminWorkoutId: 44,
      activateVisibility: true,
    }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "internal_error" });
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

  it("delegates the requested profile-scoped group", async () => {
    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, modelPublicationStatus: "stale" });
    expect(routeMocks.rejectAndPublish).toHaveBeenCalledExactlyOnceWith({ profileId: 1, groupId: 70 });
  });

  it("reports stale model state after a persisted reconciliation rejection", async () => {
    routeMocks.rejectAndPublish.mockResolvedValueOnce({ modelPublicationStatus: "stale" });

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, modelPublicationStatus: "stale" });
    expect(routeMocks.rejectAndPublish).toHaveBeenCalledExactlyOnceWith({ profileId: 1, groupId: 70 });
  });

  it("maps a failed group rejection to a server error", async () => {
    routeMocks.rejectAndPublish.mockRejectedValueOnce(new Error("database write failed"));

    const response = await reject(jsonRequest({ groupId: 70 }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "internal_error" });
  });
});
