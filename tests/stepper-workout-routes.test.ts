import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/auth/access", async () => (await import("./helpers/mock-verified-profile-auth")).mockProfileAuth);

const stepperWorkoutRepository = vi.hoisted(() => ({ list: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }));
vi.mock("@/modules/training/stepper-workout.repository", () => ({ stepperWorkoutRepository }));

import { GET, POST } from "@/app/api/v1/training/stepper-workouts/route";
import { DELETE, PUT } from "@/app/api/v1/training/stepper-workouts/[id]/route";
import { StepperTimeOverlapError } from "@/modules/training/training.errors";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const workout = { id: 4, type: "Stair Climbing", startAt: "2042-03-15T08:00:00.000Z", endAt: "2042-03-15T08:20:00.000Z", durationMinutes: 20, activeEnergyKcal: null, source: "manual" };

describe("stepper workout CRUD routes", () => {
  beforeEach(() => vi.resetAllMocks());

  it("lists and creates workout events without a made-up energy value", async () => {
    stepperWorkoutRepository.list.mockResolvedValue([workout]);
    stepperWorkoutRepository.count.mockResolvedValue(23);
    const listed = await GET(new Request("http://localhost/api/v1/training/stepper-workouts?limit=5&offset=10"));
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toEqual({ workouts: [workout], totalCount: 23 });
    expect(stepperWorkoutRepository.list).toHaveBeenCalledWith(1, { limit: 5, offset: 10 });

    const missingKey = await POST(new Request("http://localhost/api/v1/training/stepper-workouts", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ startAt: "2042-03-15T08:00:00Z", durationMinutes: 20 }),
    }));
    expect(missingKey.status).toBe(428);
    expect(stepperWorkoutRepository.create).not.toHaveBeenCalled();

    const operationId = "08a2c74a-9ff7-4aa2-8b6e-23a826938442";
    stepperWorkoutRepository.create.mockResolvedValue({ ...workout, modelPublicationStatus: "stale" });
    const created = await POST(new Request("http://localhost/api/v1/training/stepper-workouts", {
      method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": operationId },
      body: JSON.stringify({ startAt: "2042-03-15T08:00:00Z", durationMinutes: 20 }),
    }));
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toEqual({ operationId, state: "COMMITTED", workout: { ...workout, modelPublicationStatus: "stale" } });
    expect(stepperWorkoutRepository.create).toHaveBeenCalledWith(
      1, { startAt: "2042-03-15T08:00:00Z", durationMinutes: 20 }, operationId,
    );
  });

  it("refuses a second manual stepper workout of the same time and names the first one", async () => {
    const overlap = new StepperTimeOverlapError(new Date("2042-03-15T08:00:00Z"), new Date("2042-03-15T08:20:00Z"));
    const body = JSON.stringify({ startAt: "2042-03-15T08:05:00Z", durationMinutes: 20 });
    const expected = { error: "stepper_time_overlap", startAt: "2042-03-15T08:00:00.000Z", endAt: "2042-03-15T08:20:00.000Z" };
    stepperWorkoutRepository.create.mockRejectedValue(overlap);
    const created = await POST(new Request("http://localhost/api/v1/training/stepper-workouts", {
      method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": "08a2c74a-9ff7-4aa2-8b6e-23a826938442" }, body,
    }));
    expect(created.status).toBe(422);
    await expect(created.json()).resolves.toEqual(expected);

    stepperWorkoutRepository.update.mockRejectedValue(overlap);
    const updated = await PUT(new Request("http://localhost/api/v1/training/stepper-workouts/4", {
      method: "PUT", headers: { "content-type": "application/json" }, body,
    }), params("4"));
    expect(updated.status).toBe(422);
    await expect(updated.json()).resolves.toEqual(expected);
  });

  it("updates and deletes manual events and refuses other workout sources", async () => {
    stepperWorkoutRepository.update.mockResolvedValue(workout);
    const updated = await PUT(new Request("http://localhost/api/v1/training/stepper-workouts/4", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ startAt: "2042-03-15T08:00:00Z", durationMinutes: 25 }),
    }), params("4"));
    expect(updated.status).toBe(200);

    stepperWorkoutRepository.update.mockResolvedValue(null);
    const readOnly = await PUT(new Request("http://localhost/api/v1/training/stepper-workouts/4", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ startAt: "2042-03-15T08:00:00Z", durationMinutes: 25 }),
    }), params("4"));
    expect(readOnly.status).toBe(404);

    stepperWorkoutRepository.delete.mockResolvedValue({ deleted: true, modelPublicationStatus: "stale" });
    const deleted = await DELETE(new Request("http://localhost/api/v1/training/stepper-workouts/4"), params("4"));
    expect(deleted.status).toBe(204);
    expect(deleted.headers.get("X-Model-Publication-Status")).toBe("stale");
  });
});
