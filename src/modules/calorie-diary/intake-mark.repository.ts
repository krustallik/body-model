import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { isIntakeMarkLevel, type IntakeMark, type IntakeMarkLevel } from "@/modules/nutrition-source/intake-mark";
import { readIntakeMarksV1 } from "@/modules/nutrition-source/intake-mark-reader-v1";

/** A phone day holds food when any of these is set. */
const PHONE_FOOD = [
  { caloriesKcal: { not: null } }, { proteinG: { not: null } }, { fatG: { not: null } }, { carbsG: { not: null } },
];

export class IntakeMarkRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async level(profileId: number, date: string): Promise<IntakeMarkLevel | null> {
    const row = await this.client.intakeMark.findUnique({
      where: { profileId_date: { profileId, date } }, select: { level: true },
    });
    return isIntakeMarkLevel(row?.level) ? row.level : null;
  }

  marks(profileId: number, from: string, to: string): Promise<IntakeMark[]> {
    return readIntakeMarksV1(this.client, profileId, from, to);
  }

  /** Days of the period with any food from the diary or the phone. */
  async foodDates(profileId: number, from: string, to: string): Promise<Set<string>> {
    const date = { gte: from, lte: to };
    const [entries, phone] = await Promise.all([
      this.client.calorieDiaryEntry.findMany({ where: { profileId, date }, select: { date: true }, distinct: ["date"] }),
      this.client.dailyHealthData.findMany({ where: { profileId, date, OR: PHONE_FOOD }, select: { date: true } }),
    ]);
    return new Set([...entries, ...phone].map((row) => row.date));
  }

  /** The first day with any food: earlier days are not gaps, the person had not started yet. */
  async firstFoodDate(profileId: number): Promise<string | null> {
    const [entry, phone] = await Promise.all([
      this.client.calorieDiaryEntry.findFirst({ where: { profileId }, orderBy: { date: "asc" }, select: { date: true } }),
      this.client.dailyHealthData.findFirst({ where: { profileId, OR: PHONE_FOOD }, orderBy: { date: "asc" }, select: { date: true } }),
    ]);
    return [entry?.date, phone?.date].filter((date): date is string => date !== undefined).sort()[0] ?? null;
  }

  async save(profileId: number, date: string, level: IntakeMarkLevel): Promise<void> {
    await this.client.intakeMark.upsert({
      where: { profileId_date: { profileId, date } },
      create: { profileId, date, level },
      update: { level },
    });
  }
}

export const intakeMarkRepository = new IntakeMarkRepository();
