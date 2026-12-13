import { z } from "zod";

// Client-safe nutrition goal contract. Two ways to set targets:
// - "percent": a calorie target, split into protein, fat and carb shares that add up to 100.
// - "grams": explicit protein, fat and carb grams; calories follow from them.
export const NUTRITION_GOAL_MODES = ["percent", "grams"] as const;
export type NutritionGoalMode = (typeof NUTRITION_GOAL_MODES)[number];

const percentValue = z.number().finite().min(0).max(100);
const gramValue = z.number().finite().min(0).max(1000);
const calorieValue = z.number().finite().min(500).max(10_000);

export const NutritionGoalsInputSchema = z.object({
  mode: z.enum(NUTRITION_GOAL_MODES).nullable(),
  calorieGoalKcal: calorieValue.nullable().optional(),
  proteinPercent: percentValue.nullable().optional(),
  fatPercent: percentValue.nullable().optional(),
  carbsPercent: percentValue.nullable().optional(),
  proteinG: gramValue.nullable().optional(),
  fatG: gramValue.nullable().optional(),
  carbsG: gramValue.nullable().optional(),
}).strict().superRefine((goals, context) => {
  const requireFields = (keys: Array<"calorieGoalKcal" | "proteinPercent" | "fatPercent" | "carbsPercent" | "proteinG" | "fatG" | "carbsG">) => {
    for (const key of keys) {
      if (goals[key] === null || goals[key] === undefined) context.addIssue({ code: "custom", path: [key], message: "Required for this goal mode" });
    }
  };
  if (goals.mode === "percent") {
    requireFields(["calorieGoalKcal", "proteinPercent", "fatPercent", "carbsPercent"]);
    const { proteinPercent, fatPercent, carbsPercent } = goals;
    if (proteinPercent != null && fatPercent != null && carbsPercent != null && Math.abs(proteinPercent + fatPercent + carbsPercent - 100) > 0.05) {
      context.addIssue({ code: "custom", path: ["carbsPercent"], message: "Protein, fat and carb shares must add up to 100%" });
    }
  }
  if (goals.mode === "grams") requireFields(["proteinG", "fatG", "carbsG"]);
});

export type NutritionGoalsInput = z.infer<typeof NutritionGoalsInputSchema>;

export type StoredNutritionGoals = {
  mode: NutritionGoalMode | null;
  calorieGoalKcal: number | null;
  proteinPercent: number | null;
  fatPercent: number | null;
  carbsPercent: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

export type NutritionTargets = {
  calorieKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
};

export const EMPTY_NUTRITION_GOALS: StoredNutritionGoals = {
  mode: null, calorieGoalKcal: null, proteinPercent: null, fatPercent: null, carbsPercent: null, proteinG: null, fatG: null, carbsG: null,
};

// Keeps only the fields of the chosen mode, so a switch never leaves stale numbers behind.
export function storedGoalsFromInput(input: NutritionGoalsInput): StoredNutritionGoals {
  if (input.mode === "percent") {
    return {
      ...EMPTY_NUTRITION_GOALS, mode: "percent",
      calorieGoalKcal: input.calorieGoalKcal ?? null,
      proteinPercent: input.proteinPercent ?? null,
      fatPercent: input.fatPercent ?? null,
      carbsPercent: input.carbsPercent ?? null,
    };
  }
  if (input.mode === "grams") {
    return { ...EMPTY_NUTRITION_GOALS, mode: "grams", proteinG: input.proteinG ?? null, fatG: input.fatG ?? null, carbsG: input.carbsG ?? null };
  }
  return EMPTY_NUTRITION_GOALS;
}

// Grams from a percent split: protein and carbs give 4 kcal per gram, fat gives 9 kcal per gram.
// In grams mode, calories are the energy those grams provide.
export function resolveNutritionTargets(goals: StoredNutritionGoals): NutritionTargets {
  if (goals.mode === "percent" && goals.calorieGoalKcal != null && goals.proteinPercent != null && goals.fatPercent != null && goals.carbsPercent != null) {
    const kcal = goals.calorieGoalKcal;
    return {
      calorieKcal: kcal,
      proteinG: (kcal * goals.proteinPercent) / 100 / 4,
      fatG: (kcal * goals.fatPercent) / 100 / 9,
      carbsG: (kcal * goals.carbsPercent) / 100 / 4,
    };
  }
  if (goals.mode === "grams" && goals.proteinG != null && goals.fatG != null && goals.carbsG != null) {
    return {
      calorieKcal: goals.proteinG * 4 + goals.fatG * 9 + goals.carbsG * 4,
      proteinG: goals.proteinG,
      fatG: goals.fatG,
      carbsG: goals.carbsG,
    };
  }
  return { calorieKcal: null, proteinG: null, fatG: null, carbsG: null };
}
