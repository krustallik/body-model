import type { ForecastModelRequest } from "@/modules/model-forecast/model-forecast.schema";
import { calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import { addCalendarDays, type PlanValues } from "./planning-scenario";

export type CaloriePeriod = {
  /** First day of the period, `YYYY-MM-DD`. It lasts until the next period starts. */
  from: string;
  caloriesKcal: number;
  /** Saturday and Sunday; null means the same as on weekdays. */
  weekendCaloriesKcal: number | null;
};
/** Calories that differ from the single daily number of the plan. */
export type CalorieSchedule = { weekendCaloriesKcal: number | null; periods: CaloriePeriod[] };

export const EMPTY_CALORIE_SCHEDULE: CalorieSchedule = { weekendCaloriesKcal: null, periods: [] };
export const MAX_CALORIE_PERIODS = 6;

type PlannedScenario = Exclude<ForecastModelRequest["scenario"], { mode: "recent-behavior" }>;

export function isWeekend(date: string): boolean {
  const weekday = new Date(calendarDayIndex(date) * 86_400_000).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/** Average day of a week with two weekend days. */
export function weekAverageKcal(weekdayKcal: number, weekendKcal: number | null): number {
  return (5 * weekdayKcal + 2 * (weekendKcal ?? weekdayKcal)) / 7;
}

const validCalories = (value: unknown): value is number => (
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 20_000
);
const validDate = (value: unknown): value is string => (
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
);

export function isCaloriePeriodComplete(period: CaloriePeriod): boolean {
  return validDate(period.from) && validCalories(period.caloriesKcal)
    && (period.weekendCaloriesKcal === null || validCalories(period.weekendCaloriesKcal));
}

export function isCalorieSchedule(value: unknown): value is CalorieSchedule {
  if (typeof value !== "object" || value === null) return false;
  const { weekendCaloriesKcal, periods } = value as Partial<CalorieSchedule>;
  return (weekendCaloriesKcal === null || validCalories(weekendCaloriesKcal))
    && Array.isArray(periods) && periods.length <= MAX_CALORIE_PERIODS
    && periods.every((period) => typeof period === "object" && period !== null && isCaloriePeriodComplete(period));
}

export function plannedCaloriesOn(date: string, plan: PlanValues, schedule: CalorieSchedule): number {
  const period = schedule.periods
    .filter((candidate) => candidate.from <= date)
    .reduce<CaloriePeriod | null>((latest, candidate) => (latest && latest.from > candidate.from ? latest : candidate), null);
  const { caloriesKcal, weekendCaloriesKcal } = period
    ?? { caloriesKcal: plan.caloriesKcal, weekendCaloriesKcal: schedule.weekendCaloriesKcal };
  return isWeekend(date) ? weekendCaloriesKcal ?? caloriesKcal : caloriesKcal;
}

/** Puts the calories of each planned day into the scenario; macros keep the plan's proportions. */
export function applyCalorieSchedule<T extends PlannedScenario>(input: {
  scenario: T; plan: PlanValues; schedule: CalorieSchedule; horizonDays: number; today: string;
}): T {
  const { scenario, plan, schedule, horizonDays, today } = input;
  const byDate = { ...scenario.schedule.byDate };
  for (let index = 0; index <= horizonDays; index += 1) {
    const date = addCalendarDays(today, index);
    const caloriesKcal = plannedCaloriesOn(date, plan, schedule);
    if (caloriesKcal === plan.caloriesKcal || !(plan.caloriesKcal > 0)) continue;
    const scale = caloriesKcal / plan.caloriesKcal;
    byDate[date] = {
      ...byDate[date],
      nutrition: {
        caloriesKcal, proteinG: plan.proteinG * scale, fatG: plan.fatG * scale, carbsG: plan.carbsG * scale,
      },
    };
  }
  return { ...scenario, schedule: { ...scenario.schedule, byDate } };
}
