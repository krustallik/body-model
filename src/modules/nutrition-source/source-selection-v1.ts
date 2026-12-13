export const NUTRITION_SOURCE_SELECTION_V1 = "nutrition-source-selection-v1" as const;
export type NutritionSourceV1 = "phone" | "diary";
export type NutritionValuesV1 = {
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

/** Choose one complete source per day; preserve legacy phone values when neither has positive calories. */
export function selectNutritionSourceV1(input: {
  phone: NutritionValuesV1;
  diary: NutritionValuesV1 | null;
  priority: NutritionSourceV1;
}): { source: NutritionSourceV1; values: NutritionValuesV1; revision: typeof NUTRITION_SOURCE_SELECTION_V1 } {
  const phoneHasCalories = input.phone.caloriesKcal !== null && input.phone.caloriesKcal > 0;
  const diaryHasCalories = input.diary?.caloriesKcal !== null && input.diary?.caloriesKcal !== undefined && input.diary.caloriesKcal > 0;
  const source: NutritionSourceV1 = phoneHasCalories && diaryHasCalories
    ? input.priority
    : diaryHasCalories ? "diary" : "phone";
  return {
    source,
    values: source === "diary" && input.diary !== null ? input.diary : input.phone,
    revision: NUTRITION_SOURCE_SELECTION_V1,
  };
}

export type DiaryNutritionRowV1 = {
  date: string;
  amount: number;
  caloriesKcalPer100: number | null;
  proteinGPer100: number | null;
  fatGPer100: number | null;
  carbsGPer100: number | null;
};

/** Sum amount-scaled snapshots; an unknown item keeps that day's nutrient unknown. */
export function aggregateDiaryNutritionV1(rows: readonly DiaryNutritionRowV1[]): Map<string, NutritionValuesV1> {
  const grouped = new Map<string, DiaryNutritionRowV1[]>();
  for (const row of rows) grouped.set(row.date, [...(grouped.get(row.date) ?? []), row]);
  const result = new Map<string, NutritionValuesV1>();
  for (const [date, entries] of grouped) {
    const sum = (field: keyof Omit<DiaryNutritionRowV1, "date" | "amount">): number | null =>
      entries.some((entry) => entry[field] === null)
        ? null
        : entries.reduce((total, entry) => total + (entry[field] as number) * entry.amount / 100, 0);
    result.set(date, {
      caloriesKcal: sum("caloriesKcalPer100"), proteinG: sum("proteinGPer100"),
      fatG: sum("fatGPer100"), carbsG: sum("carbsGPer100"),
    });
  }
  return result;
}
