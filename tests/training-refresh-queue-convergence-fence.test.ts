import { describe, expect, it, vi } from "vitest";
import {
  activeEnergyConvergenceFenceChanged,
  isManualModelRecalculationGenerationPending,
  readActiveEnergyConvergenceVisibilityFence,
} from "@/modules/training/training-refresh-queue";

describe("Active Energy convergence visibility token", () => {
  it("detects a complete null → present → null fence cycle through monotonic lifecycle time", async () => {
    const lifecycleTimes = [
      new Date("2026-10-17T10:00:00.000Z"),
      new Date("2026-10-17T10:00:00.002Z"),
    ];
    const client = {
      unifiedPublicationBlock: { findUnique: vi.fn().mockResolvedValue(null) },
      physiologyV7Lifecycle: { findUnique: vi.fn().mockImplementation(async () => ({
        updatedAt: lifecycleTimes.shift() ?? new Date("2026-10-17T10:00:00.002Z"),
      })) },
    };
    const before = await readActiveEnergyConvergenceVisibilityFence(client as never, 1);
    // The convergence block was created and deleted between these two reads.
    const after = await readActiveEnergyConvergenceVisibilityFence(client as never, 1);
    expect(before?.active).toBe(false);
    expect(after?.active).toBe(false);
    expect(await activeEnergyConvergenceFenceChanged(client as never, 1, before)).toBe(true);
  });
});

describe("manual model recalculation generation authorization", () => {
  it("only authorizes an uncompleted marker covered by the claimed queue generation", () => {
    expect(isManualModelRecalculationGenerationPending({
      requestedGeneration: 8, completedGeneration: 7, manualRecalculationGeneration: 8,
    })).toBe(true);
    expect(isManualModelRecalculationGenerationPending({
      requestedGeneration: 8, completedGeneration: 8, manualRecalculationGeneration: 8,
    })).toBe(false);
    expect(isManualModelRecalculationGenerationPending({
      requestedGeneration: 8, completedGeneration: 7, manualRecalculationGeneration: 9,
    })).toBe(false);
  });
});
