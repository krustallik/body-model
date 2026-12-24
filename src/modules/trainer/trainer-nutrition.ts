import type { AgentDiaryDay } from "@/modules/calorie-diary/calorie-diary.range";
import type { SharedNutrients, TraineeNutritionDayDto } from "./trainer.contract";

type SelectedDay = SharedNutrients & { date: string; nutritionSource: "phone" | "diary" };

/** The phone stores 0 for a day it has no food for, so only a positive value is data. */
const hasCalories = (day: SharedNutrients | undefined): day is SharedNutrients => day !== undefined && day.caloriesKcal !== null && day.caloriesKcal > 0;

/** One row per calendar day: the selected totals of the day and its diary entries. */
export function buildNutritionDays(diaryDays: readonly AgentDiaryDay[], selected: readonly SelectedDay[]): TraineeNutritionDayDto[] {
  const byDate = new Map(selected.map((day) => [day.date, day]));
  return diaryDays.map((diary) => {
    const day = byDate.get(diary.date);
    const entries = diary.entries.map((entry) => ({
      id: entry.id, name: entry.name, brand: entry.brand, mealSlot: entry.mealSlot, amount: entry.amount, unit: entry.unit,
      caloriesKcal: entry.caloriesKcal, proteinG: entry.proteinG, fatG: entry.fatG, carbsG: entry.carbsG,
      quick: entry.quick, portionLabel: entry.portionLabel, portionCount: entry.portionCount,
    }));
    const pick = ({ caloriesKcal, proteinG, fatG, carbsG }: SharedNutrients): SharedNutrients => ({ caloriesKcal, proteinG, fatG, carbsG });
    if (hasCalories(day)) return { date: diary.date, totals: pick(day), source: day.nutritionSource, entries };
    // Entries whose calories are zero or unknown: their own totals, where unknown stays unknown.
    if (diary.totals) return { date: diary.date, totals: pick(diary.totals), source: "diary", entries };
    return { date: diary.date, totals: null, source: null, entries };
  });
}

/** Mean calories over the days that have data; no data gives no average. */
export function averageDailyKcal(days: readonly SharedNutrients[]): { averageKcal: number | null; daysWithData: number } {
  const known = days.filter(hasCalories).map((day) => day.caloriesKcal!);
  return { averageKcal: known.length === 0 ? null : Math.round(known.reduce((sum, value) => sum + value, 0) / known.length), daysWithData: known.length };
}
