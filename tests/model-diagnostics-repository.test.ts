import { describe, expect, it, vi } from "vitest";
import type { ModelDatabaseClient } from "@/modules/model-episodes/model-episode.repository";
import { ModelDiagnosticsRepository } from "@/modules/model-diagnostics/model-diagnostics.repository";

describe("ModelDiagnosticsRepository", () => {
  it("loads compact recent evidence without reading WorkInterval rows", async () => {
    const dailyCount = vi.fn()
      .mockResolvedValueOnce(28).mockResolvedValueOnce(25).mockResolvedValueOnce(18)
      .mockResolvedValueOnce(6).mockResolvedValueOnce(1);
    const weightCount = vi.fn().mockResolvedValue(9);
    const dailyFindMany = vi.fn()
      .mockResolvedValueOnce([
        { date: "2026-08-24", status: "complete", energyExpenditureKcal: 2400, dynamicRmrKcalPerDay: 1600 },
        { date: "2026-08-25", status: "complete", energyExpenditureKcal: 2500, dynamicRmrKcalPerDay: 1610 },
      ])
      .mockResolvedValueOnce([
        { date: "2026-08-22", status: "complete", energyExpenditureKcal: 2350 },
        { date: "2026-08-23", status: "incomplete", energyExpenditureKcal: 2200 },
        { date: "2026-08-24", status: "complete", energyExpenditureKcal: 2400 },
      ]);
    const latestDay = vi.fn().mockResolvedValue({ date: "2026-08-25", status: "incomplete", energyExpenditureKcal: null });
    const client = { dailyModelState: { count: dailyCount, findMany: dailyFindMany, findFirst: latestDay }, dailyHealthData: { count: weightCount, findMany: vi.fn().mockResolvedValue([{ date: "2026-08-24" }, { date: "2026-08-25" }]) } } as unknown as ModelDatabaseClient;
    const result = await new ModelDiagnosticsRepository(client).loadEvidence({ episodeId: 7, profileId: 11, historyStartDate: "2026-01-01", recentFromDate: "2026-07-29", recentToDate: "2026-08-25", latestModeledDate: "2026-08-25" });
    expect(result).toEqual({
      modeledDayCount: 28, completeDayCount: 25, incompleteDayCount: 3,
      observedNutritionDayCount: 18, imputedNutritionDayCount: 6,
      unresolvedNutritionDayCount: 1, weightObservationCount: 9,
      fullHistoryWeightObservationCount: 9,
      recordedNutritionDayCount: 2,
      // Two eligible days are fewer than half of any window, so no period average is claimed.
      energyWindows: [
        { days: 7, maintenanceKcalPerDay: null, restingKcalPerDay: null, eligibleDays: 2 },
        { days: 14, maintenanceKcalPerDay: null, restingKcalPerDay: null, eligibleDays: 2 },
        { days: 28, maintenanceKcalPerDay: null, restingKcalPerDay: null, eligibleDays: 2 },
      ],
      energyHistory: {
        latestModeledDay: { date: "2026-08-25", status: "incomplete", expenditureKcalPerDay: null },
        previousCompletedDays: [
          { date: "2026-08-18", expenditureKcalPerDay: null },
          { date: "2026-08-19", expenditureKcalPerDay: null },
          { date: "2026-08-20", expenditureKcalPerDay: null },
          { date: "2026-08-21", expenditureKcalPerDay: null },
          { date: "2026-08-22", expenditureKcalPerDay: 2350 },
          { date: "2026-08-23", expenditureKcalPerDay: null },
          { date: "2026-08-24", expenditureKcalPerDay: 2400 },
        ],
      },
    });
    expect(dailyCount).toHaveBeenCalledTimes(5);
    expect(latestDay).toHaveBeenCalledWith({ where: { episodeId: 7, date: { equals: "2026-08-25", lte: "2026-08-25" } }, select: { date: true, status: true, energyExpenditureKcal: true } });
    expect(dailyFindMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { episodeId: 7, date: { gte: "2026-08-18", lt: "2026-08-25" } },
      orderBy: { date: "asc" },
    }));
    expect(weightCount).toHaveBeenCalledWith({ where: { profileId: 11, date: { gte: "2026-07-29", lte: "2026-08-25" }, weightKg: { gt: 0 } } });
    expect(weightCount).toHaveBeenCalledWith({ where: { profileId: 11, date: { gte: "2026-01-01", lte: "2026-08-25" }, weightKg: { gt: 0 } } });
    expect(weightCount).toHaveBeenCalledTimes(2);
    expect(weightCount.mock.calls.every(([query]) => query.where.profileId === 11)).toBe(true);
    expect(client).not.toHaveProperty("workInterval");
  });

  it("keeps history, latest estimates, coverage, and experimental summary inside the current prefix", async () => {
    const storedRows = Array.from({ length: 15 }, (_, index) => {
      const day = index + 1;
      return {
        date: `2026-10-${String(day).padStart(2, "0")}`,
        status: "complete",
        energyExpenditureKcal: day * 100,
        dynamicRmrKcalPerDay: day * 10,
      };
    });
    const dailyCount = vi.fn()
      .mockResolvedValueOnce(9).mockResolvedValueOnce(9).mockResolvedValueOnce(6)
      .mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    const weightCount = vi.fn().mockResolvedValue(4);
    const dailyFindMany = vi.fn()
      .mockResolvedValueOnce(storedRows.slice(0, 9))
      .mockResolvedValueOnce(storedRows.slice(1, 8));
    const latestDay = vi.fn().mockResolvedValue(storedRows[8]);
    const client = {
      dailyModelState: { count: dailyCount, findMany: dailyFindMany, findFirst: latestDay },
      dailyHealthData: { count: weightCount, findMany: vi.fn().mockResolvedValue([]) },
      unifiedExperimentalPhysiologyState: { findMany: vi.fn() },
    } as unknown as ModelDatabaseClient;

    const result = await new ModelDiagnosticsRepository(client)
      .loadEvidence({ episodeId: 7, profileId: 4, historyStartDate: "2026-10-01", recentFromDate: "2026-10-01", recentToDate: "2026-10-09", latestModeledDate: "2026-10-09" });

    expect(result).toMatchObject({
      modeledDayCount: 9,
      completeDayCount: 9,
      observedNutritionDayCount: 6,
      imputedNutritionDayCount: 2,
      unresolvedNutritionDayCount: 1,
      weightObservationCount: 4,
      energyHistory: {
        latestModeledDay: { date: "2026-10-09", expenditureKcalPerDay: 900 },
      },
      experimentalEnergySummary: { latestModeledExpenditureKcalPerDay: 900 },
    });
    // Nine stored days: 7 and 14 day windows have at least half their days, the 28 day window does not.
    expect(result.energyWindows).toEqual([
      { days: 7, maintenanceKcalPerDay: 600, restingKcalPerDay: 60, eligibleDays: 7 },
      { days: 14, maintenanceKcalPerDay: 500, restingKcalPerDay: 50, eligibleDays: 9 },
      { days: 28, maintenanceKcalPerDay: null, restingKcalPerDay: null, eligibleDays: 9 },
    ]);
    expect(result.energyHistory?.previousCompletedDays.every((day) => day.date < "2026-10-10")).toBe(true);
    expect(result.energyHistory?.previousCompletedDays.map((day) => day.date)).toEqual([
      "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08",
    ]);
    expect(result.energyHistory?.previousCompletedDays.map((day) => day.expenditureKcalPerDay)).toEqual([200, 300, 400, 500, 600, 700, 800]);
    expect(dailyCount.mock.calls.every(([args]) => args.where.date.lte === "2026-10-09")).toBe(true);
    expect(dailyFindMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { episodeId: 7, date: { gte: "2026-10-01", lte: "2026-10-09" } },
    }));
    expect(latestDay).toHaveBeenCalledWith(expect.objectContaining({
      where: { episodeId: 7, date: { equals: "2026-10-09", lte: "2026-10-09" } },
    }));
    expect(weightCount).toHaveBeenCalledWith({ where: { profileId: 4, date: { gte: "2026-10-01", lte: "2026-10-09" }, weightKg: { gt: 0 } } });
    expect(weightCount).toHaveBeenCalledWith({ where: { profileId: 4, date: { gte: "2026-10-01", lte: "2026-10-09" }, weightKg: { gt: 0 } } });
    expect(storedRows.slice(9).map((row) => row.date)).toEqual([
      "2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15",
    ]);
  });

  it("does not extend energy history or summary past the latest complete current day", async () => {
    const dailyCount = vi.fn().mockResolvedValue(8);
    const weightCount = vi.fn().mockResolvedValue(3);
    const dailyFindMany = vi.fn()
      .mockResolvedValueOnce([{ date: "2026-10-01", status: "complete", energyExpenditureKcal: 500, dynamicRmrKcalPerDay: 100 }])
      .mockResolvedValueOnce([]);
    const latestDay = vi.fn().mockResolvedValue({
      date: "2026-10-08", status: "complete", energyExpenditureKcal: 800,
    });
    const client = {
      dailyModelState: { count: dailyCount, findMany: dailyFindMany, findFirst: latestDay },
      dailyHealthData: { count: weightCount, findMany: vi.fn().mockResolvedValue([]) },
      unifiedExperimentalPhysiologyState: { findMany: vi.fn() },
    } as unknown as ModelDatabaseClient;

    const result = await new ModelDiagnosticsRepository(client)
      .loadEvidence({ episodeId: 7, profileId: 8, historyStartDate: "2026-09-11", recentFromDate: "2026-09-11", recentToDate: "2026-10-08", latestModeledDate: "2026-10-08" });

    expect(dailyCount).toHaveBeenCalledTimes(5);
    expect(dailyCount.mock.calls.every(([args]) => args.where.date.lte === "2026-10-08")).toBe(true);
    expect(dailyFindMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { episodeId: 7, date: { gte: "2026-09-11", lte: "2026-10-08" } },
    }));
    expect(latestDay).toHaveBeenCalledWith(expect.objectContaining({
      where: { episodeId: 7, date: { equals: "2026-10-08", lte: "2026-10-08" } },
    }));
    expect(result.energyHistory?.latestModeledDay?.date).toBe("2026-10-08");
    expect(result.energyHistory?.previousCompletedDays).toEqual(Array.from({ length: 7 }, (_, index) => ({
      date: `2026-10-${String(index + 1).padStart(2, "0")}`,
      expenditureKcalPerDay: null,
    })));
    expect(result.experimentalEnergySummary?.latestModeledExpenditureKcalPerDay).toBe(500);
  });

  it("uses the arithmetic mean for Diagnostics 28-day maintenance while retaining the daily latest estimate", async () => {
    const dates = Array.from({ length: 28 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 8, index + 1)).toISOString().slice(0, 10);
      return { date, status: "complete", energyExpenditureKcal: index === 0 ? 5_200 : index === 27 ? 2_775 : 2_500, dynamicRmrKcalPerDay: 1_600 };
    });
    const dailyCount = vi.fn().mockResolvedValue(28);
    const weightCount = vi.fn().mockResolvedValue(10);
    const dailyFindMany = vi.fn().mockResolvedValueOnce(dates).mockResolvedValueOnce([]);
    const latestDay = vi.fn().mockResolvedValue(dates[27]);
    const client = {
      dailyModelState: { count: dailyCount, findMany: dailyFindMany, findFirst: latestDay },
      dailyHealthData: { count: weightCount, findMany: vi.fn().mockResolvedValue([]) },
      unifiedExperimentalPhysiologyState: { findMany: vi.fn() },
    } as unknown as ModelDatabaseClient;

    const result = await new ModelDiagnosticsRepository(client)
      .loadEvidence({ episodeId: 7, profileId: 2, historyStartDate: "2026-09-01", recentFromDate: "2026-09-01", recentToDate: "2026-09-28", latestModeledDate: "2026-09-28" });

    expect(result.experimentalEnergySummary).toMatchObject({
      recentTypicalMaintenanceKcalPerDay: 2_606.25,
      typicalMaintenanceEligibleDays: 28,
      latestModeledExpenditureKcalPerDay: 2_775,
    });
  });

  it.each([
    { eligibleDays: 13, expectedAverage: null, latestEstimate: 3_300 },
    { eligibleDays: 14, expectedAverage: 2_750, latestEstimate: 3_400 },
  ])("keeps the existing 14-day minimum for the Diagnostics arithmetic mean ($eligibleDays eligible days)", async ({ eligibleDays, expectedAverage, latestEstimate }) => {
    const rows = Array.from({ length: 28 }, (_, index) => {
      const day = index + 1;
      const included = day > 28 - eligibleDays;
      return {
        date: `2026-09-${String(day).padStart(2, "0")}`,
        status: "complete",
        energyExpenditureKcal: included ? 2_000 + (day - (28 - eligibleDays)) * 100 : null,
        dynamicRmrKcalPerDay: 1_600,
      };
    });
    const dailyCount = vi.fn().mockResolvedValue(28);
    const dailyFindMany = vi.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    const client = {
      dailyModelState: {
        count: dailyCount,
        findMany: dailyFindMany,
        findFirst: vi.fn().mockResolvedValue(rows[27]),
      },
      dailyHealthData: { count: vi.fn().mockResolvedValue(10), findMany: vi.fn().mockResolvedValue([]) },
      unifiedExperimentalPhysiologyState: { findMany: vi.fn() },
    } as unknown as ModelDatabaseClient;

    const result = await new ModelDiagnosticsRepository(client)
      .loadEvidence({ episodeId: 7, profileId: 2, historyStartDate: "2026-09-01", recentFromDate: "2026-09-01", recentToDate: "2026-09-28", latestModeledDate: "2026-09-28" });

    expect(result.experimentalEnergySummary).toMatchObject({
      recentTypicalMaintenanceKcalPerDay: expectedAverage,
      typicalMaintenanceEligibleDays: eligibleDays,
      latestModeledExpenditureKcalPerDay: latestEstimate,
    });
  });
});

