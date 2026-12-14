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

/**
 * The columns every reader loads for a diary day. Reading a diary row without `basisAmount` mis-scales a piece or a
 * serving, so each reader selects this one object instead of listing the columns itself.
 */
export const DIARY_NUTRITION_ROW_SELECT = {
  date: true, amount: true, basisAmount: true,
  caloriesKcalPer100: true, proteinGPer100: true, fatGPer100: true, carbsGPer100: true,
} as const;

/**
 * One diary entry snapshot. The nutrient columns hold values per `basisAmount` of the entry's unit: 100 for grams and
 * millilitres, 1 for a piece or a serving. The database column is never null and defaults to 100, so a missing
 * `basisAmount` only occurs in a test double and is read as 100.
 */
export type DiaryNutritionRowV1 = {
  date: string;
  amount: number;
  basisAmount?: number;
  caloriesKcalPer100: number | null;
  proteinGPer100: number | null;
  fatGPer100: number | null;
  carbsGPer100: number | null;
};

const DEFAULT_BASIS = 100;

/** Nutrient of the entry's amount, or null when the value or its basis is unusable. Unknown is never zero. */
function scaledNutrient(entry: DiaryNutritionRowV1, per: number | null): number | null {
  const basis = entry.basisAmount ?? DEFAULT_BASIS;
  if (per === null || !Number.isFinite(basis) || basis <= 0) return null;
  return per * entry.amount / basis;
}

/** Sum amount-scaled snapshots; an unknown item keeps that day's nutrient unknown. */
export function aggregateDiaryNutritionV1(rows: readonly DiaryNutritionRowV1[]): Map<string, NutritionValuesV1> {
  const grouped = new Map<string, DiaryNutritionRowV1[]>();
  for (const row of rows) grouped.set(row.date, [...(grouped.get(row.date) ?? []), row]);
  const result = new Map<string, NutritionValuesV1>();
  for (const [date, entries] of grouped) {
    const sum = (field: "caloriesKcalPer100" | "proteinGPer100" | "fatGPer100" | "carbsGPer100"): number | null => {
      const scaled = entries.map((entry) => scaledNutrient(entry, entry[field]));
      return scaled.some((value) => value === null) ? null : scaled.reduce<number>((total, value) => total + (value as number), 0);
    };
    result.set(date, {
      caloriesKcal: sum("caloriesKcalPer100"), proteinG: sum("proteinGPer100"),
      fatG: sum("fatGPer100"), carbsG: sum("carbsGPer100"),
    });
  }
  return result;
}
