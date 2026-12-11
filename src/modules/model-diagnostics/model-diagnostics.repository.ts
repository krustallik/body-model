import { prisma } from "@/lib/db/prisma";
import type { ModelDatabaseClient } from "@/modules/model-episodes/model-episode.repository";
import type { DiagnosticsEvidence } from "./model-diagnostics.types";
import { buildUnifiedEnergySummaryV1 } from "@/model/unified-experimental-physiology-v1/energy-summary";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";

export class ModelDiagnosticsRepository {
  constructor(private readonly client: ModelDatabaseClient = prisma) {}

  async loadEvidence(input: {
    episodeId: number;
    profileId: number;
    historyStartDate: string;
    recentFromDate: string;
    recentToDate: string;
    latestModeledDate: string | null;
  }): Promise<DiagnosticsEvidence> {
    const { episodeId, profileId, historyStartDate, recentFromDate, recentToDate, latestModeledDate } = input;
    const [modeledDayCount, completeDayCount, observedNutritionDayCount, imputedNutritionDayCount, unresolvedNutritionDayCount, weightObservationCount, fullHistoryWeightObservationCount] = await Promise.all([
      this.client.dailyModelState.count({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate } } }),
      this.client.dailyModelState.count({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate }, status: "complete" } }),
      this.client.dailyModelState.count({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate }, nutritionSource: "observed" } }),
      this.client.dailyModelState.count({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate }, nutritionSource: { in: ["imputed-local", "imputed-fallback"] } } }),
      this.client.dailyModelState.count({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate }, nutritionSource: "missing" } }),
      this.client.dailyHealthData.count({ where: { profileId, date: { gte: recentFromDate, lte: recentToDate }, weightKg: { gt: 0 } } }),
      this.client.dailyHealthData.count({ where: { profileId, date: { gte: historyStartDate, lte: recentToDate }, weightKg: { gt: 0 } } }),
    ]);
    // Days the user actually logged, read from source rows (not from modeled states, which skip gaps).
    const diaryClient = this.client as unknown as { calorieDiaryEntry?: { findMany: (args: unknown) => Promise<Array<{ date: string }>> } };
    const [phoneLoggedRows, diaryLoggedRows] = await Promise.all([
      this.client.dailyHealthData.findMany({
        where: { profileId, date: { gte: recentFromDate, lte: recentToDate }, caloriesKcal: { not: null } },
        select: { date: true },
      }),
      diaryClient.calorieDiaryEntry?.findMany({
        where: { profileId, date: { gte: recentFromDate, lte: recentToDate }, caloriesKcalPer100: { not: null } },
        select: { date: true },
      }) ?? Promise.resolve([]),
    ]);
    const recordedNutritionDayCount = new Set([...phoneLoggedRows, ...diaryLoggedRows].map((row) => row.date)).size;
    const unified = (this.client as unknown as { unifiedExperimentalPhysiologyState?: { findMany: (args: unknown) => Promise<unknown[]> } }).unifiedExperimentalPhysiologyState;
    const [energyRows, latestModeledDay, previousCalendarRows] = await Promise.all([
      this.client.dailyModelState.findMany({ where: { episodeId, date: { gte: recentFromDate, lte: recentToDate } }, orderBy: { date: "asc" }, select: { date: true, status: true, energyExpenditureKcal: true, dynamicRmrKcalPerDay: true } }),
      latestModeledDate
        ? this.client.dailyModelState.findFirst({ where: { episodeId, date: { equals: latestModeledDate, lte: recentToDate } }, select: { date: true, status: true, energyExpenditureKcal: true } })
        : Promise.resolve(null),
      latestModeledDate
        ? this.client.dailyModelState.findMany({
          where: { episodeId, date: { gte: addCalendarDays(latestModeledDate, -7), lt: latestModeledDate } },
          orderBy: { date: "asc" },
          select: { date: true, status: true, energyExpenditureKcal: true },
        })
        : Promise.resolve([]),
    ]);
    const previousRowsByDate = new Map(previousCalendarRows.map((row) => [row.date, row]));
    const previousCompletedDays = latestModeledDate
      ? Array.from({ length: 7 }, (_, index) => addCalendarDays(latestModeledDate, index - 7))
        .map((date) => {
          const row = previousRowsByDate.get(date);
          return {
            date,
            expenditureKcalPerDay: row?.status === "complete"
              && typeof row.energyExpenditureKcal === "number"
              && Number.isFinite(row.energyExpenditureKcal)
              ? row.energyExpenditureKcal
              : null,
          };
        })
      : [];
    const energySummaryDays = energyRows.map((row) => ({
      date: row.date,
      productionTdeeKcalPerDay: row.energyExpenditureKcal,
      dynamicRmrKcalPerDay: row.dynamicRmrKcalPerDay,
    }));
    const energySummary = unified ? buildUnifiedEnergySummaryV1({
      days: energySummaryDays,
      todayDate: new Date().toISOString().slice(0, 10),
    }) : null;
    const latestEnergyDay = [...energySummaryDays].reverse()
      .find((day) => day.productionTdeeKcalPerDay !== null) ?? null;
    const maintenanceWindowStart = latestEnergyDay
      ? addCalendarDays(latestEnergyDay.date, -(energySummary?.typicalMaintenanceWindowDays ?? 28) + 1)
      : null;
    const eligibleMaintenanceValues = maintenanceWindowStart
      ? energySummaryDays
        .filter((day) => day.date >= maintenanceWindowStart && day.productionTdeeKcalPerDay !== null)
        .map((day) => day.productionTdeeKcalPerDay!)
      : [];
    const recentAverageMaintenanceKcalPerDay = energySummary?.recentTypicalMaintenanceKcalPerDay !== null
      && energySummary?.recentTypicalMaintenanceKcalPerDay !== undefined
      && eligibleMaintenanceValues.length === energySummary.typicalMaintenanceEligibleDays
      ? eligibleMaintenanceValues.reduce((average, value, index) => average + (value - average) / (index + 1), 0)
      : null;
    const experimentalEnergySummary = energySummary
      ? { ...energySummary, recentTypicalMaintenanceKcalPerDay: recentAverageMaintenanceKcalPerDay }
      : null;
    const energyWindows = ([7, 14, 28] as const).map((days) => {
      if (latestEnergyDay === null) return { days, maintenanceKcalPerDay: null, restingKcalPerDay: null, eligibleDays: 0 };
      const from = addCalendarDays(latestEnergyDay.date, -days + 1);
      const inWindow = energySummaryDays.filter((day) => day.date >= from && day.date <= latestEnergyDay.date);
      const tdee = inWindow.flatMap((day) => day.productionTdeeKcalPerDay === null ? [] : [day.productionTdeeKcalPerDay]);
      const rmr = inWindow.flatMap((day) => day.dynamicRmrKcalPerDay === null ? [] : [day.dynamicRmrKcalPerDay]);
      // Require at least half of the window so a couple of stray days are not shown as a period average.
      const minimum = Math.ceil(days / 2);
      const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
      return {
        days,
        maintenanceKcalPerDay: tdee.length >= minimum ? mean(tdee) : null,
        restingKcalPerDay: rmr.length >= minimum ? mean(rmr) : null,
        eligibleDays: tdee.length,
      };
    });
    return {
      modeledDayCount,
      completeDayCount,
      incompleteDayCount: modeledDayCount - completeDayCount,
      observedNutritionDayCount,
      recordedNutritionDayCount,
      imputedNutritionDayCount,
      unresolvedNutritionDayCount,
      weightObservationCount,
      fullHistoryWeightObservationCount,
      ...(experimentalEnergySummary === null ? {} : { experimentalEnergySummary }),
      energyWindows,
      energyHistory: {
        latestModeledDay: latestModeledDay && (latestModeledDay.status === "complete" || latestModeledDay.status === "incomplete")
          ? { date: latestModeledDay.date, status: latestModeledDay.status, expenditureKcalPerDay: latestModeledDay.energyExpenditureKcal }
          : null,
        previousCompletedDays,
      },
    };
  }
}

export type UnsavedWorkoutsSummary = { count: number; activeEnergyKcal: number | null; fromDate: string };

/** Workouts recorded after the saved model's last day; their energy is not in the model yet. */
export async function loadUnsavedWorkoutsSummary(
  client: ModelDatabaseClient,
  input: { profileId: number; afterDate: string },
): Promise<UnsavedWorkoutsSummary | null> {
  const rows = await client.workout.findMany({
    where: {
      profileId: input.profileId,
      hiddenFromHistory: false,
      supersededByWorkoutId: null,
      dailyHealthData: { date: { gt: input.afterDate } },
    },
    select: { activeEnergyKcal: true, manualActiveEnergyKcal: true, dailyHealthData: { select: { date: true } } },
  });
  if (rows.length === 0) return null;
  const known = rows.map((row) => row.activeEnergyKcal ?? row.manualActiveEnergyKcal).filter((value): value is number => value !== null);
  const fromDate = rows.map((row) => row.dailyHealthData.date).sort()[0]!;
  return {
    count: rows.length,
    // Null when no workout carries energy; a partial sum is not presented as a total.
    activeEnergyKcal: known.length === rows.length ? Math.round(known.reduce((sum, value) => sum + value, 0)) : null,
    fromDate,
  };
}

export const modelDiagnosticsRepository = new ModelDiagnosticsRepository();
