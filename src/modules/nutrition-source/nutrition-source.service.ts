import { prisma } from "@/lib/db/prisma";
import { selectNutritionForDaysV1 } from "./nutrition-source-reader-v1";

type NutritionDay = {
  date: string;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

export type NutritionWindowOptions<T extends NutritionDay> = {
  /** Inclusive calendar range; diary-only dates inside it are added as days. */
  window: { from: string; to: string };
  /** Builds the empty day for a date that has diary calories but no phone row. */
  makeMissingDay: (date: string) => T;
};

/**
 * Presents each day's calories and macros from the source the person's rule
 * picks (diary or phone) and says which one it was. Raw phone observations and
 * diary snapshots stay untouched in storage.
 */
export async function applyNutritionSourceToDays<T extends NutritionDay>(
  profileId: number,
  days: readonly T[],
  options?: NutritionWindowOptions<T>,
): Promise<Array<T & { nutritionSource: "phone" | "diary" }>> {
  if (days.length === 0 && options === undefined) return [];
  const dates = days.map(({ date }) => date).sort();
  const selected = await selectNutritionForDaysV1({
    client: prisma,
    profileId,
    fromDate: options?.window.from ?? dates[0]!,
    toDate: options?.window.to ?? dates[dates.length - 1]!,
    days,
    makeMissingDay: options?.makeMissingDay,
  });
  return selected.map(({ nutritionSourceRevision: _revision, ...day }) => day as unknown as T & { nutritionSource: "phone" | "diary" });
}

/**
 * Calories and macros of an inclusive range of calendar days, each day from its selected source. Days with neither a
 * phone row nor diary calories are left out.
 */
export async function loadNutritionForPeriod(
  profileId: number,
  period: { from: string; to: string },
): Promise<Array<NutritionDay & { nutritionSource: "phone" | "diary" }>> {
  const phoneDays = await prisma.dailyHealthData.findMany({
    where: { profileId, date: { gte: period.from, lte: period.to } },
    orderBy: { date: "asc" },
    select: { date: true, caloriesKcal: true, proteinG: true, fatG: true, carbsG: true },
  });
  return applyNutritionSourceToDays<NutritionDay>(profileId, phoneDays, {
    window: period,
    makeMissingDay: (date) => ({ date, caloriesKcal: null, proteinG: null, fatG: null, carbsG: null }),
  });
}
