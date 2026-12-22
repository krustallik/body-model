import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";

const invalidationMock = vi.hoisted(() => ({ invalidate: vi.fn() }));

vi.mock("@/modules/activity/active-energy-invalidation", () => ({
  invalidateWorkoutEnergyInTransactionV1: invalidationMock.invalidate,
}));

import { rejectStepperReconciliationV1 } from "@/modules/training/stepper-reconciliation.service";

describe("rejectStepperReconciliationV1", () => {
  it("locks the profile and rejects a missing or foreign group before touching candidates", async () => {
    const executeRaw = vi.fn(async () => 1);
    const findGroup = vi.fn().mockResolvedValue(null);
    const findCandidates = vi.fn();
    const updateCandidates = vi.fn();
    const transaction = {
      $executeRaw: executeRaw,
      stepperReconciliationGroup: { findUnique: findGroup },
      stepperReconciliationCandidate: {
        findMany: findCandidates,
        updateMany: updateCandidates,
      },
    } as unknown as Prisma.TransactionClient;
    const client = {
      $connect: vi.fn(),
      $transaction: vi.fn((work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(transaction)),
    } as unknown as PrismaClient;

    await expect(rejectStepperReconciliationV1(client, { profileId: 17, groupId: 902 }))
      .rejects.toThrow("stepper reconciliation group not found");

    expect(client.$transaction).toHaveBeenCalledOnce();
    expect(executeRaw).toHaveBeenCalledOnce();
    expect(findGroup).toHaveBeenCalledExactlyOnceWith({
      where: { profileId_id: { profileId: 17, id: 902 } },
      select: { id: true },
    });
    expect(findCandidates).not.toHaveBeenCalled();
    expect(updateCandidates).not.toHaveBeenCalled();
  });

  it("rejects the scoped group transactionally and returns its unique workout IDs", async () => {
    const executeRaw = vi.fn(async () => 1);
    const findGroup = vi.fn()
      .mockResolvedValueOnce({ id: 902 })
      .mockResolvedValueOnce({
        profileId: 17,
        candidates: [
          { manualWorkoutId: 44, garminWorkoutId: 31 },
          { manualWorkoutId: 44, garminWorkoutId: 52 },
        ],
      });
    const findCandidates = vi.fn().mockResolvedValue([
      { manualWorkoutId: 44, garminWorkoutId: 31 },
      { manualWorkoutId: 44, garminWorkoutId: 52 },
    ]);
    const updateCandidates = vi.fn().mockResolvedValue({ count: 2 });
    const updateGroup = vi.fn().mockResolvedValue({ id: 902 });
    const findWorkouts = vi.fn().mockResolvedValue([
      { startAt: new Date("2026-01-03T10:00:00.000Z"), endAt: new Date("2026-01-03T10:30:00.000Z") },
      { startAt: new Date("2026-01-03T11:00:00.000Z"), endAt: new Date("2026-01-03T11:30:00.000Z") },
      { startAt: new Date("2026-01-03T12:00:00.000Z"), endAt: new Date("2026-01-03T12:30:00.000Z") },
    ]);
    const transaction = {
      $executeRaw: executeRaw,
      stepperReconciliationGroup: { findUnique: findGroup, update: updateGroup },
      stepperReconciliationCandidate: { findMany: findCandidates, updateMany: updateCandidates },
      workout: { findMany: findWorkouts },
    } as unknown as Prisma.TransactionClient;
    const client = {
      $connect: vi.fn(),
      $transaction: vi.fn((work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(transaction)),
    } as unknown as PrismaClient;

    invalidationMock.invalidate.mockResolvedValueOnce("2026-01-03");
    await expect(rejectStepperReconciliationV1(client, { profileId: 17, groupId: 902 }))
      .resolves.toEqual([31, 44, 52]);

    expect(executeRaw).toHaveBeenCalledOnce();
    expect(findGroup).toHaveBeenNthCalledWith(1, {
      where: { profileId_id: { profileId: 17, id: 902 } },
      select: { id: true },
    });
    expect(findCandidates).toHaveBeenCalledExactlyOnceWith({
      where: { profileId: 17, groupId: 902 },
      select: { manualWorkoutId: true, garminWorkoutId: true },
    });
    expect(updateCandidates).toHaveBeenCalledExactlyOnceWith({
      where: { profileId: 17, groupId: 902 },
      data: { candidateStatus: "rejected" },
    });
    expect(updateGroup).toHaveBeenCalledExactlyOnceWith({
      where: { profileId_id: { profileId: 17, id: 902 } },
      data: { status: "rejected", provisionalWorkoutId: null, evaluationRevision: { increment: 1 } },
    });
    expect(findWorkouts).toHaveBeenCalledExactlyOnceWith({
      where: { profileId: 17, id: { in: [44, 31, 52] } },
      select: { startAt: true, endAt: true },
    });
    expect(invalidationMock.invalidate).toHaveBeenCalledOnce();
    const invalidationInput = invalidationMock.invalidate.mock.calls[0]?.[0];
    expect(invalidationInput).toMatchObject({
      profileId: 17,
      workoutIds: [44, 31, 52],
      staleMatchingAliasesOnly: true,
    });
    expect(invalidationInput.tx).toBe(transaction);
  });

  it("handles an empty-candidate group and a missing group during invalidation without extra workout queries", async () => {
    invalidationMock.invalidate.mockClear();
    const executeRaw = vi.fn(async () => 1);
    const findGroup = vi.fn()
      .mockResolvedValueOnce({ id: 903 })
      .mockResolvedValueOnce({ profileId: 17, candidates: [] });
    const findCandidates = vi.fn().mockResolvedValue([]);
    const updateCandidates = vi.fn().mockResolvedValue({ count: 0 });
    const updateGroup = vi.fn().mockResolvedValue({ id: 903 });
    const findWorkouts = vi.fn();
    const transaction = {
      $executeRaw: executeRaw,
      stepperReconciliationGroup: { findUnique: findGroup, update: updateGroup },
      stepperReconciliationCandidate: { findMany: findCandidates, updateMany: updateCandidates },
      workout: { findMany: findWorkouts },
    } as unknown as Prisma.TransactionClient;
    const client = {
      $connect: vi.fn(),
      $transaction: vi.fn((work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(transaction)),
    } as unknown as PrismaClient;

    invalidationMock.invalidate.mockResolvedValueOnce(null);
    await expect(rejectStepperReconciliationV1(client, { profileId: 17, groupId: 903 })).resolves.toEqual([]);
    expect(findWorkouts).not.toHaveBeenCalled();
    expect(invalidationMock.invalidate).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 17,
      workoutIds: [],
      affectedInstants: [],
      staleMatchingAliasesOnly: true,
    }));

    invalidationMock.invalidate.mockClear();
    findGroup.mockReset()
      .mockResolvedValueOnce({ id: 904 })
      .mockResolvedValueOnce(null);
    await expect(rejectStepperReconciliationV1(client, { profileId: 17, groupId: 904 })).resolves.toEqual([]);
    expect(invalidationMock.invalidate).not.toHaveBeenCalled();
  });
});
