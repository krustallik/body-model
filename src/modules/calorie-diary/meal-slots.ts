// Client-safe meal slot contract shared by the diary UI and the server schemas.
export const MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;

export type MealSlot = (typeof MEAL_SLOTS)[number];

export const MEAL_SLOT_LABELS: Record<MealSlot, readonly [string, string]> = {
  breakfast: ["Сніданок", "Breakfast"],
  lunch: ["Обід", "Lunch"],
  dinner: ["Вечеря", "Dinner"],
  snack: ["Перекус", "Snack"],
};

export function isMealSlot(value: unknown): value is MealSlot {
  return typeof value === "string" && (MEAL_SLOTS as readonly string[]).includes(value);
}
