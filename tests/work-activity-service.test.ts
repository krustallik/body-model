import { Prisma, type PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  estimateWorkActivityForDay,
  getWorkActivityDiagnosticsForDay,
} from "@/modules/work-intervals/work-activity.service";
import { dailyActivityView } from "@/modules/work-intervals/work-activity-view";

function clientFixture(options: { missingDay?: boolean; useReceivedAt?: boolean } = {}) {
  const times = ["08:05", "16:05", "22:00"];
  const steps = [1_200, 4_700, 7_200];
  const distances = [0.8, 3.3, 5.1];
  return {
    profile: {
      findUnique: vi.fn().mockResolvedValue({
        sex: "male",
        dateOfBirth: new Date("1990-05-12T00:00:00Z"),
        heightCm: new Prisma.Decimal("180"),
      }),
    },
    dailyHealthData: {
      findUnique: vi.fn().mockResolvedValue(options.missingDay ? null : {
        weightKg: 80,
        walkingDistanceKm: new Prisma.Decimal("5.1"),
        averageWalkingSpeedKmh: new Prisma.Decimal("5.2"),
        strengthTrainingMinutes: new Prisma.Decimal("30"),
      }),
    },
    healthSyncSnapshot: {
      findMany: vi.fn().mockResolvedValue(times.map((time, index) => ({
        receivedAt: new Date(`2026-08-23T${time}:00Z`),
        syncedAt: options.useReceivedAt ? null : new Date(`2026-08-23T${time}:00Z`),
        steps: steps[index],
        walkingDistanceKm: new Prisma.Decimal(String(distances[index])),
      }))),
    },
    healthActivityInterval: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    workInterval: {
      findMany: vi.fn().mockResolvedValue([{
        id: 1,
        startAt: new Date("2026-08-23T08:00:00Z"),
        endAt: new Date("2026-08-23T16:00:00Z"),
        category: "standingLight",
        breakMinutes: 30,
      }]),
    },
  } as unknown as PrismaClient;
}

describe("daily work activity orchestration", () => {
  it("uses sync timestamps, subtracts work walking, and combines work activity once", async () => {
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, clientFixture());
    expect(result.snapshotTimestampPolicy).toBe("syncedAt-or-receivedAt");
    expect(result.walking.workWalkingDistanceKm).toBeCloseTo(2.5, 12);
    expect(result.walking.outsideWorkWalkingDistanceKm).toBeCloseTo(2.6, 12);
    expect(result.occupationalIntervals[0]).toMatchObject({
      id: 1, durationHours: 8, category: "standingLight",
      method: "hybrid-walking-residual", workWalkingDistanceKm: 2.5,
      walkingSpeedKmh: 5.2, fallbackReason: null,
      clockDurationMinutes: 480, breakMinutes: 30, breakSource: "user-entered",
      activeWorkMinutes: 450,
    });
    expect(result.occupationalIntervals[0].activityKcal).toBeCloseTo(
      result.occupationalIntervals[0].walkingActivityKcal!
      + result.occupationalIntervals[0].residualActivityKcal!,
      12,
    );
    expect(result.activity).not.toBeNull();
    expect(result.activity!.totalActivityKcal).toBeCloseTo(
      result.activity!.occupationalActivityKcal
      + result.activity!.outsideWorkWalkingActivityKcal,
      12,
    );
  });

  it("does not require strength data to calculate work activity", async () => {
    const client = clientFixture() as unknown as {
      dailyHealthData: { findUnique: ReturnType<typeof vi.fn> };
    };
    client.dailyHealthData.findUnique.mockResolvedValue({
      weightKg: 80,
      walkingDistanceKm: new Prisma.Decimal("5.1"),
      averageWalkingSpeedKmh: new Prisma.Decimal("5.2"),
    });
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, client as unknown as PrismaClient);
    expect(result.activity).toMatchObject({
      occupationalActivityKcal: expect.any(Number),
      outsideWorkWalkingActivityKcal: expect.any(Number),
      totalActivityKcal: expect.any(Number),
    });
  });

  it("uses interval records for work walking when the modern Health source is present", async () => {
    const client = clientFixture() as unknown as {
      healthActivityInterval: { findMany: ReturnType<typeof vi.fn> };
    };
    client.healthActivityInterval.findMany.mockResolvedValue([
      { metric: "steps", startAt: new Date("2026-08-23T07:45:00Z"), endAt: new Date("2026-08-23T08:15:00Z"), value: new Prisma.Decimal("60") },
      { metric: "steps", startAt: new Date("2026-08-23T08:15:00Z"), endAt: new Date("2026-08-23T16:15:00Z"), value: new Prisma.Decimal("480") },
      { metric: "walking-distance-km", startAt: new Date("2026-08-23T07:45:00Z"), endAt: new Date("2026-08-23T08:15:00Z"), value: new Prisma.Decimal("0.3") },
      { metric: "walking-distance-km", startAt: new Date("2026-08-23T08:15:00Z"), endAt: new Date("2026-08-23T16:15:00Z"), value: new Prisma.Decimal("2.4") },
    ]);
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, client as unknown as PrismaClient);
    expect(result.walking.intervals[0]).toMatchObject({
      snapshotCoverage: null,
      estimatedWalkingDistanceKm: { value: 2.475, start: { method: "interval-overlap" } },
    });
    expect(result.walking.outsideWorkWalkingDistanceKm).toBeCloseTo(2.625, 12);
  });

  it("exposes legacy break provenance without silently applying the UI default", async () => {
    const client = clientFixture() as unknown as {
      workInterval: { findMany: ReturnType<typeof vi.fn> };
    };
    client.workInterval.findMany.mockResolvedValue([{
      id: 1,
      startAt: new Date("2026-08-23T08:00:00Z"),
      endAt: new Date("2026-08-23T16:00:00Z"),
      category: "standingLight",
      breakMinutes: null,
    }]);
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, client as unknown as PrismaClient);
    expect(result.occupationalIntervals[0]).toMatchObject({
      breakMinutes: null,
      breakDurationHours: null,
      breakSource: "legacy-unreported",
      activeWorkMinutes: 480,
    });
  });

  it("falls back to server receivedAt when the iPhone sent no explicit sync time", async () => {
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, clientFixture({ useReceivedAt: true }));
    expect(result.walking.workWalkingDistanceKm).toBeCloseTo(2.5, 12);
  });

  it("returns unavailable activity when the daily aggregate is missing", async () => {
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, clientFixture({ missingDay: true }));
    expect(result.walking.outsideWorkWalkingDistanceKm).toBeNull();
    expect(result.activity).toBeNull();
  });

  it("labels a category-only fallback when boundary reconstruction is unavailable", async () => {
    const client = clientFixture() as unknown as {
      healthSyncSnapshot: { findMany: ReturnType<typeof vi.fn> };
    };
    client.healthSyncSnapshot.findMany.mockResolvedValue([]);
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, client as unknown as PrismaClient);
    expect(result.occupationalIntervals[0]).toMatchObject({
      method: "category-only-fallback",
      fallbackReason: "work-walking-unavailable",
      workWalkingDistanceKm: null,
    });
    expect(result.walking.outsideWorkWalkingDistanceKm).toBeNull();
    expect(result.activity).toBeNull();
  });

  it("keeps explicit zero work walking distinct from unavailable", async () => {
    const client = clientFixture() as unknown as {
      healthSyncSnapshot: { findMany: ReturnType<typeof vi.fn> };
    };
    client.healthSyncSnapshot.findMany.mockResolvedValue([
      { receivedAt: new Date("2026-08-23T08:05:00Z"), syncedAt: null,
        steps: 1_200, walkingDistanceKm: new Prisma.Decimal("0.8") },
      { receivedAt: new Date("2026-08-23T16:05:00Z"), syncedAt: null,
        steps: 4_700, walkingDistanceKm: new Prisma.Decimal("0.8") },
      { receivedAt: new Date("2026-08-23T22:00:00Z"), syncedAt: null,
        steps: 7_200, walkingDistanceKm: new Prisma.Decimal("5.1") },
    ]);
    const result = await estimateWorkActivityForDay({ profileId: 1,
      date: "2026-08-23", weightKg: 80, rmrKcalPerDay: 1_800,
    }, client as unknown as PrismaClient);
    expect(result.walking.workWalkingDistanceKm).toBe(0);
    expect(result.occupationalIntervals[0]).toMatchObject({
      method: "hybrid-walking-residual", workWalkingDistanceKm: 0,
      walkingDurationHours: 0, walkingActivityKcal: 0,
    });
  });

  it("derives RMR from profile and daily weight for the UI endpoint", async () => {
    const result = await getWorkActivityDiagnosticsForDay("2026-08-23", 1, clientFixture());
    expect(result.unavailableReason).toBeNull();
    expect(result.diagnostics?.date).toBe("2026-08-23");
    expect(result.diagnostics?.activity).not.toBeNull();
  });

  it("reports missing profile or daily weight without manufacturing kcal", async () => {
    const missingProfile = clientFixture() as unknown as {
      profile: { findUnique: ReturnType<typeof vi.fn> };
    };
    missingProfile.profile.findUnique.mockResolvedValue(null);
    await expect(getWorkActivityDiagnosticsForDay(
      "2026-08-23", 1, missingProfile as unknown as PrismaClient,
    )).resolves.toMatchObject({ diagnostics: null, unavailableReason: "profile-physiology-or-weight-missing" });
    await expect(getWorkActivityDiagnosticsForDay(
      "2026-08-23", 1, clientFixture({ missingDay: true }),
    )).resolves.toMatchObject({ diagnostics: null, unavailableReason: "profile-physiology-or-weight-missing" });
  });

  it("calculates category-only work kcal and summary totals even without steps, walking distance, or phone sync", async () => {
    const client = {
      profile: {
        findUnique: vi.fn().mockResolvedValue({
          sex: "male",
          dateOfBirth: new Date("1990-05-12T00:00:00Z"),
          heightCm: new Prisma.Decimal("180"),
          healthSyncPreferences: { healthSyncEnabled: false, stepsTracking: false, walkingDistance: false, workTracking: true },
        }),
      },
      dailyHealthData: {
        findUnique: vi.fn().mockResolvedValue({
          weightKg: 80,
          walkingDistanceKm: null,
          averageWalkingSpeedKmh: null,
        }),
      },
      healthSyncSnapshot: { findMany: vi.fn().mockResolvedValue([]) },
      healthActivityInterval: { findMany: vi.fn().mockResolvedValue([]) },
      workInterval: {
        findMany: vi.fn().mockResolvedValue([{
          id: 10,
          startAt: new Date("2026-08-23T08:00:00Z"),
          endAt: new Date("2026-08-23T16:00:00Z"),
          category: "manualLight",
          breakMinutes: 30,
        }]),
      },
    } as unknown as PrismaClient;

    const result = await estimateWorkActivityForDay({
      profileId: 1,
      date: "2026-08-23",
      weightKg: 80,
      rmrKcalPerDay: 1_800,
    }, client);

    expect(result.occupationalIntervals[0]).toMatchObject({
      id: 10,
      method: "category-only-fallback",
      fallbackReason: "work-walking-unavailable",
      activeWorkMinutes: 450,
    });
    expect(result.occupationalIntervals[0]!.activityKcal).toBeGreaterThan(0);

    const view = dailyActivityView(result);
    expect(view.occupationalActivityKcal).toBeCloseTo(result.occupationalIntervals[0]!.activityKcal, 6);
    expect(view.totalActivityKcal).toBeCloseTo(result.occupationalIntervals[0]!.activityKcal, 6);
    expect(view.outsideWorkWalkingActivityKcal).toBeNull();
  });
});
