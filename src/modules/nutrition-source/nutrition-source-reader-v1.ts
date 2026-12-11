import { aggregateDiaryNutritionV1, selectNutritionSourceV1 } from "./source-selection-v1";

type NutritionDayV1 = {
  date: string;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

type NutritionReaderClient = {
  profile?: { findUnique?: (args: unknown) => Promise<{ calorieSourcePriority: string } | null> };
  calorieDiaryEntry?: { findMany?: (args: unknown) => Promise<Array<{
    date: string; amount: number; caloriesKcalPer100: number | null; proteinGPer100: number | null;
    fatGPer100: number | null; carbsGPer100: number | null;
  }>> };
};

/** Load profile/date-scoped diary snapshots and arbitrate them against phone values. */
export async function selectNutritionForDaysV1<T extends NutritionDayV1>(input: {
  client: unknown;
  profileId: number;
  fromDate: string;
  toDate: string;
  days: readonly T[];
}): Promise<Array<T & { nutritionSource: "phone" | "diary"; nutritionSourceRevision: "nutrition-source-selection-v1" }>> {
  const client = input.client as NutritionReaderClient;
  const [profile, diaryRows] = await Promise.all([
    client.profile?.findUnique?.({ where: { id: input.profileId }, select: { calorieSourcePriority: true } }) ?? Promise.resolve(null),
    client.calorieDiaryEntry?.findMany?.({
      where: { profileId: input.profileId, date: { gte: input.fromDate, lte: input.toDate } },
      select: {
        date: true, amount: true, caloriesKcalPer100: true, proteinGPer100: true, fatGPer100: true, carbsGPer100: true,
      },
    }) ?? Promise.resolve([]),
  ]);
  const diaryByDate = aggregateDiaryNutritionV1(diaryRows);
  const priority = profile?.calorieSourcePriority === "diary" ? "diary" : "phone";
  return input.days.map((day) => {
    const selection = selectNutritionSourceV1({
      phone: {
        caloriesKcal: day.caloriesKcal, proteinG: day.proteinG, fatG: day.fatG, carbsG: day.carbsG,
      },
      diary: diaryByDate.get(day.date) ?? null,
      priority,
    });
    return {
      ...day,
      ...selection.values,
      nutritionSource: selection.source,
      nutritionSourceRevision: selection.revision,
    };
  });
}
