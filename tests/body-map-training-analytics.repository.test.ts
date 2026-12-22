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

import {
  readBodyMapStatsV2,
  readBodyMapTrainingAnalyticsV1,
} from "@/modules/training/body-map-training-analytics.repository";

const sessionDate = "2026-09-03";
const updatedAt = new Date("2026-09-03T18:00:00.000Z");

describe("Body Map analytics repository", () => {
  beforeEach(() => {
    mocks.sessions.mockReset();
    mocks.health.mockReset();
    mocks.sleep.mockReset();
    mocks.activeEpisode.mockReset().mockResolvedValue(null);
    mocks.sessions.mockResolvedValue([{
      id: 41,
      effectiveAccountingAt: new Date(`${sessionDate}T12:00:00.000Z`),
      matchedWorkout: null,
      webStartedAt: new Date(`${sessionDate}T12:00:00.000Z`),
      createdAt: new Date(`${sessionDate}T12:00:00.000Z`),
      accountingTimeZone: "UTC",
      sessionIntent: null,
      sessionLoadAssessment: null,
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [],
    }]);
    mocks.health.mockResolvedValue([]);
    mocks.sleep.mockResolvedValue(new Map());
  });

  it("does not claim a nutrition source when a daily row has no recorded nutrition values", async () => {
    mocks.health.mockResolvedValue([{ date: sessionDate, caloriesKcal: null, proteinG: null, updatedAt }]);

    const result = await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-09-10T00:00:00.000Z"));

    expect(result.sessionContexts[0]?.nutrition).toEqual({
      status: "unavailable",
      date: sessionDate,
      caloriesKcal: null,
      proteinG: null,
      source: null,
      updatedAt: null,
    });
  });

  it("queries retrospective dates at the app's local date boundaries while retaining live timestamp filters", async () => {
    await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-04-02T23:30:00.000Z"));

    const where = mocks.sessions.mock.calls[0]?.[0].where;
    const retrospective = where.OR.find((clause: Record<string, unknown>) => clause.entryMode === "MANUAL_RETROSPECTIVE");
    expect(retrospective).toEqual({
      entryMode: "MANUAL_RETROSPECTIVE",
      trainingLocalDate: { gte: expect.any(String), lte: "2026-04-03" },
    });
    // The local lookback instant is 2025-12-11 23:30Z, which is Dec 12 in Bratislava.
    expect(retrospective.trainingLocalDate.gte).toBe("2025-12-12");
    expect(where.OR).toContainEqual(expect.objectContaining({
      entryMode: { not: "MANUAL_RETROSPECTIVE" },
      createdAt: expect.objectContaining({ gte: expect.any(Date), lte: expect.any(Date) }),
    }));
  });

  it("uses the profile's active model timezone for retrospective query and projection bounds", async () => {
    mocks.activeEpisode.mockResolvedValue({ id: 8, timezone: "America/Adak" });
    const manualSession = (id: number, trainingLocalDate: string) => ({
      id,
      entryMode: "MANUAL_RETROSPECTIVE",
      trainingLocalDate,
      effectiveAccountingAt: null,
      matchedWorkout: null,
      webStartedAt: null,
      createdAt: new Date("2026-04-02T23:29:00.000Z"),
      accountingTimeZone: null,
      sessionIntent: null,
      sessionLoadAssessment: null,
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [],
    });
    mocks.sessions.mockResolvedValue([
      manualSession(43, "2026-03-05"),
      manualSession(44, "2026-04-02"),
      manualSession(45, "2026-04-03"),
    ]);

    const result = await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-04-02T23:30:00.000Z"));

    const where = mocks.sessions.mock.calls[0]?.[0].where;
    const retrospective = where.OR.find((clause: Record<string, unknown>) => clause.entryMode === "MANUAL_RETROSPECTIVE");
    expect(retrospective.trainingLocalDate.gte).toBe("2025-12-11");
    expect(retrospective.trainingLocalDate.lte).toBe("2026-04-02");
    // Mar 5/Apr 2 are the Adak range edges. Apr 3 would fit the default
    // Europe/Bratislava range, but is tomorrow in this profile's active zone.
    expect(result.sessions.map(({ id, sessionDate }) => ({ id, sessionDate }))).toEqual([
      { id: 43, sessionDate: "2026-03-05" },
      { id: 44, sessionDate: "2026-04-02" },
    ]);
    expect(result.sessionContexts.map(({ sessionId, timeZone }) => ({ sessionId, timeZone }))).toEqual([
      { sessionId: 43, timeZone: "America/Adak" },
      { sessionId: 44, timeZone: "America/Adak" },
    ]);
    expect(mocks.health.mock.calls[0]?.[0].where.date).toEqual({ gte: "2026-03-05", lte: "2026-04-02" });
  });

  it("keeps training analytics available when active episode lookup fails", async () => {
    mocks.activeEpisode.mockRejectedValue(new Error("episode store unavailable"));

    const result = await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-09-10T00:00:00.000Z"));

    expect(result.sessions.map(({ id }) => id)).toEqual([41]);
    expect(result.energyBalanceContext).toMatchObject({
      status: "unavailable",
      reason: "model-energy-not-current",
      sourceEpisodeId: null,
    });
    expect(mocks.sessions).toHaveBeenCalledOnce();
  });

  it("reads a post-session assessment independently from the legacy training intent", async () => {
    mocks.sessions.mockResolvedValue([{
      id: 42,
      effectiveAccountingAt: new Date(`${sessionDate}T12:00:00.000Z`),
      matchedWorkout: null,
      webStartedAt: new Date(`${sessionDate}T12:00:00.000Z`),
      createdAt: new Date(`${sessionDate}T12:00:00.000Z`),
      accountingTimeZone: "UTC",
      sessionIntent: "easy-deload",
      sessionLoadAssessment: "LIGHTER",
      trainingBlockLabel: null,
      trainingWeekNumber: null,
      exercises: [],
    }]);

    const result = await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-09-10T00:00:00.000Z"));

    expect(result.sessions[0]?.loadAssessment).toMatchObject({ status: "lighter", source: "manual", reason: "manual-response" });
  });

  it("preserves source and update time when at least one nutrition value is recorded", async () => {
    mocks.health.mockResolvedValue([{ date: sessionDate, caloriesKcal: null, proteinG: 120, updatedAt }]);

    const result = await readBodyMapTrainingAnalyticsV1(41, 4, new Date("2026-09-10T00:00:00.000Z"));

    expect(result.sessionContexts[0]?.nutrition).toEqual({
      status: "recorded",
      date: sessionDate,
      caloriesKcal: null,
      proteinG: 120,
      source: "daily-health-record",
      updatedAt: updatedAt.toISOString(),
    });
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
