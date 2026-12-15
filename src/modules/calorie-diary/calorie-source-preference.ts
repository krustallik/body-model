import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";

export const CalorieSourcePrioritySchema = z.enum(["phone", "diary"]);
export type CalorieSourcePriority = z.infer<typeof CalorieSourcePrioritySchema>;

export class CalorieSourcePreferenceRepository {
  constructor(private readonly client = prisma) {}

  get(profileId: number) {
    return this.client.profile.findUnique({ where: { id: profileId }, select: { calorieSourcePriority: true } })
      .then((row) => row ? { calorieSourcePriority: CalorieSourcePrioritySchema.parse(row.calorieSourcePriority) } : null);
  }

  /** The phone is a nutrition source only while phone sync is on. */
  async isPhoneSourceAvailable(profileId: number): Promise<boolean> {
    const row = await this.client.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true } });
    return resolveHealthSyncPreferences(row?.healthSyncPreferences).healthSyncEnabled;
  }

  async update(profileId: number, priority: CalorieSourcePriority) {
    try {
      const row = await this.client.profile.update({ where: { id: profileId }, data: { calorieSourcePriority: priority }, select: { calorieSourcePriority: true } });
      return { calorieSourcePriority: CalorieSourcePrioritySchema.parse(row.calorieSourcePriority) };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2025") return null;
      throw error;
    }
  }
}

export const calorieSourcePreferenceRepository = new CalorieSourcePreferenceRepository();
