import type { Prisma, PrismaClient } from "@prisma/client";
import { storedRowMatches } from "@/lib/stored-row";
import type { EpisodeCalculation } from "./episode-calculation";

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

/** Writes the calculated days that differ from the stored ones; a repeated calculation writes nothing. */
export async function persistDailyModelStates(
  client: PrismaClient | Prisma.TransactionClient,
  episodeId: number,
  states: EpisodeCalculation["dailyStates"],
): Promise<void> {
  const storedStates = new Map((await client.dailyModelState.findMany({
    where: { episodeId, date: { in: states.map(({ date }) => date) } },
  })).map((row) => [row.date, row]));
  for (const state of states) {
    const data = {
      status: state.status,
      dataQuality: state.dataQuality,
      nutritionSource: state.nutrition.source,
      nutritionImputationMethod: state.nutrition.method,
      nutritionReferenceDayCount: state.nutrition.referenceDayCount,
      nutritionGapLength: state.nutrition.gapLength,
      nutritionImputationDiagnostics: jsonValue({
        referenceDates: state.nutrition.referenceDates,
        observedFields: state.nutrition.observedFields,
        imputedFields: state.nutrition.imputedFields,
        referenceCaloriesMedian: state.nutrition.referenceCaloriesMedian,
        referenceCaloriesMad: state.nutrition.referenceCaloriesMad,
        referenceMacroMadG: state.nutrition.referenceMacroMadG,
        dependency: state.nutrition.dependency,
      }),
      sourceQuality: jsonValue(state.sourceQuality),
      missingFields: jsonValue(state.missingFields),
      modelVersion: state.modelVersion,
      startWeightKg: state.startWeightKg,
      endWeightKg: state.endWeightKg,
      fatMassKg: state.fatMassKg,
      leanTissueKg: state.leanTissueKg,
      glycogenKg: state.glycogenKg,
      extracellularFluidDeviationLiters:
        state.extracellularFluidDeviationLiters,
      dynamicRmrKcalPerDay: state.dynamicRmrKcalPerDay,
      tefKcalPerDay: state.tefKcalPerDay,
      activityKcalPerDay: state.activityKcalPerDay,
      adaptiveThermogenesisKcalPerDay:
        state.adaptiveThermogenesisKcalPerDay,
      energyIntakeKcal: state.energyIntakeKcal,
      energyExpenditureKcal: state.energyExpenditureKcal,
      energyBalanceKcal: state.energyBalanceKcal,
      deltaFatKg: state.deltaFatKg,
      deltaLeanTissueKg: state.deltaLeanTissueKg,
      deltaGlycogenKg: state.deltaGlycogenKg,
      filteredWeightKg: state.filteredWeightKg,
      weightFilterVarianceKg2: state.weightFilterVarianceKg2,
    };
    if (storedRowMatches(storedStates.get(state.date), data)) continue;
    await client.dailyModelState.upsert({
      where: { episodeId_date: { episodeId, date: state.date } },
      create: { episodeId, date: state.date, ...data },
      update: data,
    });
  }
}
