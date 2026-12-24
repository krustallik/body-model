/** Energy of protein, carbohydrate and fat, kcal per gram (Atwater general factors). */
const KCAL_PER_GRAM = { protein: 4, carbs: 4, fat: 9 } as const;
/** Labels round, and fibre gives less than 4 kcal per gram, so a smaller excess says nothing. */
const RELATIVE_SLACK = 1.35;
const ABSOLUTE_SLACK_KCAL = 40;

type Macros = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };

/**
 * The energy that the typed macros carry when it is clearly more than the typed calories; `null` when the numbers fit.
 * The other direction is not an error: alcohol has calories and no macros.
 */
export function macroEnergyAboveCalories(value: Macros): number | null {
  if (value.caloriesKcal === null || value.proteinG === null || value.fatG === null || value.carbsG === null) return null;
  const energy = value.proteinG * KCAL_PER_GRAM.protein + value.carbsG * KCAL_PER_GRAM.carbs + value.fatG * KCAL_PER_GRAM.fat;
  return energy > value.caloriesKcal * RELATIVE_SLACK + ABSOLUTE_SLACK_KCAL ? Math.round(energy) : null;
}
