import { prisma } from "@/lib/db/prisma";
import { NUTRITION_GOAL_MODES, storedGoalsFromInput, type NutritionGoalsInput, type StoredNutritionGoals } from "./nutrition-goals";

const goalsSelect = {
  nutritionGoalMode: true,
  calorieGoalKcal: true,
  proteinGoalPercent: true,
  fatGoalPercent: true,
  carbsGoalPercent: true,
  proteinGoalG: true,
  fatGoalG: true,
  carbsGoalG: true,
} as const;

type GoalsRow = {
  nutritionGoalMode: string | null;
  calorieGoalKcal: number | null;
  proteinGoalPercent: number | null;
  fatGoalPercent: number | null;
  carbsGoalPercent: number | null;
  proteinGoalG: number | null;
  fatGoalG: number | null;
  carbsGoalG: number | null;
};

function toStored(row: GoalsRow): StoredNutritionGoals {
  const mode = NUTRITION_GOAL_MODES.find((value) => value === row.nutritionGoalMode) ?? null;
  return {
    mode,
    calorieGoalKcal: row.calorieGoalKcal,
    proteinPercent: row.proteinGoalPercent,
    fatPercent: row.fatGoalPercent,
    carbsPercent: row.carbsGoalPercent,
    proteinG: row.proteinGoalG,
    fatG: row.fatGoalG,
    carbsG: row.carbsGoalG,
  };
}

export class NutritionGoalsRepository {
  constructor(private readonly client = prisma) {}

  async get(profileId: number): Promise<StoredNutritionGoals | null> {
    const row = await this.client.profile.findUnique({ where: { id: profileId }, select: goalsSelect });
    return row ? toStored(row) : null;
  }

  async update(profileId: number, input: NutritionGoalsInput): Promise<StoredNutritionGoals | null> {
    const stored = storedGoalsFromInput(input);
    try {
      const row = await this.client.profile.update({
        where: { id: profileId },
        data: {
          nutritionGoalMode: stored.mode,
          calorieGoalKcal: stored.calorieGoalKcal,
          proteinGoalPercent: stored.proteinPercent,
          fatGoalPercent: stored.fatPercent,
          carbsGoalPercent: stored.carbsPercent,
          proteinGoalG: stored.proteinG,
          fatGoalG: stored.fatG,
          carbsGoalG: stored.carbsG,
        },
        select: goalsSelect,
      });
      return toStored(row);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2025") return null;
      throw error;
    }
  }
}

export const nutritionGoalsRepository = new NutritionGoalsRepository();
