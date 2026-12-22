import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sessions: vi.fn(),
  health: vi.fn(),
  sleep: vi.fn(),
  activeEpisode: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    strengthDiarySession: { findMany: mocks.sessions },
    dailyHealthData: { findMany: mocks.health },
  },
}));

vi.mock("@/modules/health/sleep.repository", () => ({
  SleepRepository: class {
    summariesByDates(...args: unknown[]) {
      return mocks.sleep(...args);
    }
  },
}));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    async getActive() { return mocks.activeEpisode(); }
    async history() { return null; }
  },
}));

import { readBodyMapStatsV2 } from "@/modules/training/body-map-training-analytics.repository";

const sessionDate = "2026-09-03";

describe("Body Map v2 stats repository", () => {
  beforeEach(() => {
    mocks.sessions.mockReset();
    mocks.health.mockReset().mockResolvedValue([]);
    mocks.sleep.mockReset().mockResolvedValue(new Map());
    mocks.activeEpisode.mockReset().mockResolvedValue(null);
  });

  it("reads v2 BodyMap stats for bounded and all-time periods", async () => {
    mocks.sessions.mockResolvedValue([{
      id: 50,
      entryMode: "LIVE",
      trainingLocalDate: null,
      effectiveAccountingAt: new Date(`${sessionDate}T12:00:00.000Z`),
      matchedWorkout: null,
      webStartedAt: new Date(`${sessionDate}T12:00:00.000Z`),
      createdAt: new Date(`${sessionDate}T12:00:00.000Z`),
      accountingTimeZone: "UTC",
      sessionIntent: "regular",
      sessionLoadAssessment: null,
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [{
        id: 500,
        snapshotExerciseName: "Bench press",
        sortOrder: 1,
        plannedSets: 3,
        plannedRepsMin: 8,
        plannedRepsMax: 10,
        plannedRir: 2,
        resistanceType: "EXTERNAL_WEIGHT",
        muscleMappingSnapshot: null,
        sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
        sets: [{
          id: 5001,
          setNumber: 1,
          reps: 8,
          weightKg: { toNumber: () => 35 },
          bandNominalResistanceKg: null,
          loadAccountingOverride: null,
          rir: 2,
          restBeforeSeconds: null,
          completedAt: new Date(`${sessionDate}T12:10:00.000Z`),
        }],
      }],
    }]);

    const bounded = await readBodyMapStatsV2(41, "1m", new Date("2026-09-10T00:00:00.000Z"));
    expect(bounded.overview.sessionCount).toBe(1);
    expect(bounded.overview.totalSetCount).toBe(1);

    const allTime = await readBodyMapStatsV2(41, "all", new Date("2026-09-10T00:00:00.000Z"));
    expect(allTime.requestedPeriod).toBe("all");
    expect(allTime.overview.sessionCount).toBe(1);
    const secondCallWhere = mocks.sessions.mock.calls[1]?.[0].where;
    expect(secondCallWhere.OR).toBeUndefined();
  });
});
