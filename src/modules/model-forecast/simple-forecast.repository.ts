import { prisma } from "@/lib/db/prisma";
import { DIARY_NUTRITION_ROW_SELECT, type DiaryNutritionRowV1 } from "@/modules/nutrition-source/source-selection-v1";

/** Reads for the simple (weight-only) forecast. No decisions here: the service and the pure model decide. */
export class SimpleForecastRepository {
  async getProfileInputs(profileId: number) {
    return prisma.profile.findUnique({
      where: { id: profileId },
      select: { sex: true, dateOfBirth: true, heightCm: true, targetWeightKg: true, healthSyncPreferences: true },
    });
  }

  /** Most recent recorded weight on or before `asOfDate`, however old, so the service can say when it was. */
  async getLatestWeighIn(profileId: number, asOfDate: string): Promise<{ date: string; weightKg: number } | null> {
    const row = await prisma.dailyHealthData.findFirst({
      where: { profileId, weightKg: { not: null }, date: { lte: asOfDate } },
      orderBy: { date: "desc" },
      select: { date: true, weightKg: true },
    });
    return row && row.weightKg !== null ? { date: row.date, weightKg: row.weightKg } : null;
  }

  /** Diary rows for an inclusive date range, scaled by the service's aggregation. */
  async getDiaryRows(profileId: number, fromDate: string, toDate: string): Promise<DiaryNutritionRowV1[]> {
    return prisma.calorieDiaryEntry.findMany({
      where: { profileId, date: { gte: fromDate, lte: toDate } },
      select: DIARY_NUTRITION_ROW_SELECT,
    });
  }
}

export const simpleForecastRepository = new SimpleForecastRepository();
