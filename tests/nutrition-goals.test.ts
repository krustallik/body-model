import { describe, expect, it } from "vitest";
import { NutritionGoalsInputSchema, resolveNutritionTargets, storedGoalsFromInput } from "@/modules/calorie-diary/nutrition-goals";

describe("nutrition goals", () => {
  it("derives grams from a calorie goal and a percentage split", () => {
    const parsed = NutritionGoalsInputSchema.parse({ mode: "percent", calorieGoalKcal: 2000, proteinPercent: 30, fatPercent: 30, carbsPercent: 40 });
    const targets = resolveNutritionTargets(storedGoalsFromInput(parsed));
    expect(targets.calorieKcal).toBe(2000);
    expect(targets.proteinG).toBeCloseTo(150, 5);
    expect(targets.fatG).toBeCloseTo(66.67, 1);
    expect(targets.carbsG).toBeCloseTo(200, 5);
  });

  it("requires the percentage split to add up to 100", () => {
    const base = { mode: "percent" as const, calorieGoalKcal: 2000, proteinPercent: 30, fatPercent: 30, carbsPercent: 40 };
    expect(NutritionGoalsInputSchema.safeParse(base).success).toBe(true);
    expect(NutritionGoalsInputSchema.safeParse({ ...base, carbsPercent: 35 }).success).toBe(false);
  });

  it("uses grams directly and stores nothing from the other mode", () => {
    const parsed = NutritionGoalsInputSchema.parse({ mode: "grams", proteinG: 150, fatG: 70, carbsG: 200, calorieGoalKcal: 1500 });
    const stored = storedGoalsFromInput(parsed);
    expect(stored).toMatchObject({ mode: "grams", calorieGoalKcal: null, proteinPercent: null, proteinG: 150, fatG: 70, carbsG: 200 });
    expect(resolveNutritionTargets(stored).calorieKcal).toBe(2030);
  });

  it("requires every gram value in grams mode and allows clearing the goal", () => {
    expect(NutritionGoalsInputSchema.safeParse({ mode: "grams", proteinG: 150, fatG: 70 }).success).toBe(false);
    expect(NutritionGoalsInputSchema.safeParse({ mode: null }).success).toBe(true);
    expect(resolveNutritionTargets(storedGoalsFromInput(NutritionGoalsInputSchema.parse({ mode: null })))).toEqual({
      calorieKcal: null, proteinG: null, fatG: null, carbsG: null,
    });
  });
});
