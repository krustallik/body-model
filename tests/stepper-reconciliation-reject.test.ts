import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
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
});
