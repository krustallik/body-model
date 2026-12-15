import { prisma } from "@/lib/db/prisma";

/** Local dates with a recorded weight, read for the bodyweight weigh-in gate. */
export class BodyweightWeighInRepository {
  async listWeighInDates(profileId: number, from: string, to: string): Promise<string[]> {
    const rows = await prisma.dailyHealthData.findMany({
      where: { profileId, weightKg: { not: null }, date: { gte: from, lte: to } },
      select: { date: true },
    });
    return rows.map((row) => row.date);
  }
}

export const bodyweightWeighInRepository = new BodyweightWeighInRepository();
