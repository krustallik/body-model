import { describe, expect, it, vi } from "vitest";
import { PrismaHealthSyncRepository } from "@/modules/health/health.repository";
import { currentPhysiologyV7Versions } from "@/modules/model-episodes/physiology-v7-persistence";

vi.mock("@/modules/activity/active-energy-invalidation", () => ({
  invalidateWorkoutEnergyInTransactionV1: vi.fn().mockResolvedValue(null),
  invalidateStepperMassDependenciesInTransactionV1: vi.fn().mockResolvedValue(null),
}));

describe("sleep segment persistence", () => {
  it("creates sleep segments with skipDuplicates and ignores outer sync date for attribution", async () => {
    const createMany = vi.fn(async () => ({ count: 2 }));
    const transaction = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn(async () => 0),
      physiologyV7Lifecycle: {
        upsert: vi.fn(async () => ({
          profileId: 1,
          staleFromDate: null,
          currentThroughDate: null,
          productionStaleFromDate: null,
          productionPublishedGeneration: null,
          unifiedPublishedGeneration: null,
          ...currentPhysiologyV7Versions,
        })),
        findUnique: vi.fn(async () => null),
      },
      dailyHealthData: {
        findUnique: vi.fn(async () => null),
        upsert: vi.fn(async () => ({ id: 11 })),
      },
      healthSyncSnapshot: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        create: vi.fn(async ({ data }: { data: { date: string; receivedAt: Date; syncedAt: Date | null; steps: number | null } }) => ({
          id: 1,
          date: data.date,
          receivedAt: data.receivedAt,
          syncedAt: data.syncedAt,
          steps: data.steps,
        })),
      },
      healthMetricSample: { findMany: vi.fn(async () => []), upsert: vi.fn(async () => ({})) },
      workout: {
        findMany: vi.fn(async () => []),
        update: vi.fn(async () => ({})),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        createMany: vi.fn(async () => ({ count: 0 })),
      },
      heartRateSample: { createManyAndReturn: vi.fn(async () => []) },
      restingHeartRateSample: { createMany: vi.fn(async () => ({ count: 0 })) },
      sleepSegment: { findMany: vi.fn(async () => []), createMany },
    };
    const client = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
    };

    const repository = new PrismaHealthSyncRepository(1, client as never);
    await repository.syncDay(
      {
        date: "2026-09-17",
        sleepSegments: [
          {
            startAt: "2026-09-16T22:41:00+02:00",
            endAt: "2026-09-16T23:10:00+02:00",
            state: "core",
            rawState: "Повільний",
          },
          {
            startAt: "2026-09-16T23:10:00+02:00",
            endAt: "2026-09-16T23:46:00+02:00",
            state: "deep",
            rawState: "Глибокий",
          },
        ],
      } as never,
      { date: "2026-09-17" },
      { timezone: "Europe/Bratislava", receivedAt: new Date("2026-09-17T08:00:00Z"), syncedAt: null },
    );

    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          profileId: 1,
          startAt: new Date("2026-09-16T22:41:00+02:00"),
          endAt: new Date("2026-09-16T23:10:00+02:00"),
          startOffsetMinutes: 120,
          endOffsetMinutes: 120,
          state: "core",
          rawState: "Повільний",
          source: "shortcut",
        },
        {
          profileId: 1,
          startAt: new Date("2026-09-16T23:10:00+02:00"),
          endAt: new Date("2026-09-16T23:46:00+02:00"),
          startOffsetMinutes: 120,
          endOffsetMinutes: 120,
          state: "deep",
          rawState: "Глибокий",
          source: "shortcut",
        },
      ],
      skipDuplicates: true,
    });
  });
});
