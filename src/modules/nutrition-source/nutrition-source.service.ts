import { prisma } from "@/lib/db/prisma";
import { selectNutritionForDaysV1 } from "./nutrition-source-reader-v1";

type NutritionDay = {
  date: string;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

/**
 * Presents each day's calories and macros from the source the person's rule
 * picks (diary or phone) and says which one it was. Raw phone observations and
 * diary snapshots stay untouched in storage.
 */
export async function applyNutritionSourceToDays<T extends NutritionDay>(
  profileId: number,
  days: readonly T[],
): Promise<Array<T & { nutritionSource: "phone" | "diary" }>> {
  if (days.length === 0) return [];
  const dates = days.map(({ date }) => date).sort();
  const selected = await selectNutritionForDaysV1({
    client: prisma,
    profileId,
    fromDate: dates[0]!,
    toDate: dates[dates.length - 1]!,
    days,
  });
  return selected.map(({ nutritionSourceRevision: _revision, ...day }) => day as unknown as T & { nutritionSource: "phone" | "diary" });
}
