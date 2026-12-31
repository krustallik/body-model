import type { PlanValues } from "@/modules/planning-scenario/planning-scenario";
import { DEFAULT_PLAN } from "@/modules/planning-scenario/planning-scenario";
import { isWeekend } from "@/modules/planning-scenario/calorie-schedule";
import { PLANNING_ADAPTER_KM_PER_STEP } from "@/modules/planning-activity/planning-activity-adapter";
import type { ForecastBehaviorDay } from "./forecast.types";

/** The "As lately" plan averages the food of this many complete days (incomplete days are skipped, not counted). */
export const RECENT_HABITS_WINDOW_DAYS = 14;
/** Movement, training and work repeat over weeks, so two weeks of them predict the next month worse than six. */
export const RECENT_HABITS_ACTIVITY_WINDOW_DAYS = 42;
/**
 * How far back the window may extend to find enough complete days. Skipped
 * incomplete days push the window back instead of shrinking the average.
 */
export const RECENT_HABITS_MAX_LOOKBACK_DAYS = 60;
/** Fewer complete donor days than this and no plan is suggested. */
export const RECENT_HABITS_MIN_DAYS = 7;

const DAY_MS = 86_400_000;

/** One unusual day may move the planned food only this far: the median plus or minus this many robust spreads. */
const FOOD_CAP_SPREADS = 2;
/** A very even fortnight still allows this share of the median as one spread. */
const FOOD_CAP_MINIMUM_SPREAD_SHARE = 0.08;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * The food of each day for the plan only: a day far from the usual one (a feast,
 * a fast) is pulled to the limit and its macros shrink or grow with it. History
 * and body state always use the whole day.
 */
export function capUnusualFoodDays(
  days: readonly ForecastBehaviorDay["nutrition"][],
): ForecastBehaviorDay["nutrition"][] {
  if (days.length === 0) return [];
  const usual = median(days.map((day) => day.caloriesKcal));
  const spread = Math.max(
    FOOD_CAP_MINIMUM_SPREAD_SHARE * usual,
    1.4826 * median(days.map((day) => Math.abs(day.caloriesKcal - usual))),
  );
  return days.map((day) => {
    const capped = Math.min(usual + FOOD_CAP_SPREADS * spread, Math.max(usual - FOOD_CAP_SPREADS * spread, day.caloriesKcal));
    if (capped === day.caloriesKcal || day.caloriesKcal <= 0) return day;
    const share = capped / day.caloriesKcal;
    return { caloriesKcal: capped, proteinG: day.proteinG * share, fatG: day.fatG * share, carbsG: day.carbsG * share };
  });
}

/**
 * The newest `count` complete days, newest first. Incomplete days must already be
 * removed by the caller; they are never counted, so the window extends past them.
 */
export function newestCompleteDays<T extends { date: string }>(
  donors: readonly T[],
  count: number = RECENT_HABITS_WINDOW_DAYS,
): T[] {
  return [...donors].sort((left, right) => right.date.localeCompare(left.date)).slice(0, count);
}

/** Calendar days covered from the oldest used day through the latest completed day, inclusive. */
export function recentWindowSpanDays(oldestUsedDate: string, latestCompletedDate: string): number {
  return Math.round((Date.parse(`${latestCompletedDate}T00:00:00Z`) - Date.parse(`${oldestUsedDate}T00:00:00Z`)) / DAY_MS) + 1;
}

/** What was really eaten on the days behind the plan. */
export type RecentIntake = { days: number; averageKcal: number; weekdayKcal: number | null; weekendKcal: number | null };

export type RecentHabitsSummary =
  | { status: "ok"; plan: PlanValues; eligibleDays: number; windowDays: number; activityDays?: number; intake?: RecentIntake }
  | { status: "insufficient"; eligibleDays: number; windowDays: number };

const WORK_CATEGORIES: ReadonlySet<PlanValues["workCategory"]> = new Set([
  "standingLight", "manualLight", "standingLightModerate", "manualModerate",
]);

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function mode<T>(values: readonly [T, ...T[]]): T {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = values[0];
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) { best = value; bestCount = count; }
  }
  return best;
}

const roundTo = (value: number, digits = 0) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

function strengthMinutesOf(day: ForecastBehaviorDay): number {
  const fromEvents = (day.workoutActivity?.events ?? [])
    .filter((event) => event.classification === "traditional-strength-training")
    .reduce((sum, event) => sum + (event.durationMinutes ?? 0), 0);
  // Days without explicit workout events still carry a daily strength-minutes total.
  return fromEvents > 0 ? fromEvents : day.strengthTrainingMinutes;
}

function otherMinutesOf(day: ForecastBehaviorDay): number {
  return (day.workoutActivity?.events ?? [])
    .filter((event) => event.classification !== "traditional-strength-training")
    .reduce((sum, event) => sum + (event.durationMinutes ?? 0), 0);
}

export function recentIntake(days: readonly { date: string; caloriesKcal: number }[]): RecentIntake | undefined {
  if (days.length === 0) return undefined;
  const average = (weekend: boolean) => {
    const values = days.filter(({ date }) => isWeekend(date) === weekend).map(({ caloriesKcal }) => caloriesKcal);
    return values.length > 0 ? roundTo(mean(values)) : null;
  };
  return {
    days: days.length,
    averageKcal: roundTo(mean(days.map(({ caloriesKcal }) => caloriesKcal))),
    weekdayKcal: average(false),
    weekendKcal: average(true),
  };
}

/**
 * Turns the complete donor days of the last window into the planning form
 * values. `days` gives the food, `activityDays` (a longer window) the rest. Averages for amounts that are continuous (food, steps, minutes), the
 * weekly rate for counts (training and work days). Pure and deterministic.
 */
export function summarizeRecentHabits(
  days: readonly ForecastBehaviorDay[],
  windowDays: number = RECENT_HABITS_WINDOW_DAYS,
  activityDays: readonly ForecastBehaviorDay[] = days,
): RecentHabitsSummary {
  const eligibleDays = days.length;
  if (eligibleDays < RECENT_HABITS_MIN_DAYS) return { status: "insufficient", eligibleDays, windowDays };

  const perWeek = (count: number) => Math.min(7, Math.round((count / activityDays.length) * 7));
  const strengthDays = activityDays.map(strengthMinutesOf).filter((minutes) => minutes > 0);
  const otherDays = activityDays.map(otherMinutesOf).filter((minutes) => minutes > 0);
  const workDays = activityDays.filter((day) => day.occupation.length > 0);
  const workIntervals = workDays.flatMap((day) => day.occupation);
  const knownCategories = workIntervals
    .map((interval) => interval.category)
    .filter((category): category is PlanValues["workCategory"] => WORK_CATEGORIES.has(category as PlanValues["workCategory"]));

  const firstCategory = knownCategories[0];
  const food = capUnusualFoodDays(days.map((day) => day.nutrition));
  // Medians of the walking itself: a plan should not assume a general pace or a shift without steps.
  const usualOf = (values: readonly (number | null | undefined)[], digits: number) => {
    const known = values.filter((value): value is number => value !== null && value !== undefined);
    return known.length > 0 ? roundTo(median(known), digits) : undefined;
  };
  const workWalkingDistanceKm = usualOf(workIntervals.map((interval) => interval.workWalkingDistanceKm), 2);
  const workWalkingSpeedKmh = usualOf(workIntervals.map((interval) => interval.averageWalkingSpeedKmh || null), 1);
  const walkingSpeedKmh = usualOf(activityDays.map((day) => day.averageWalkingSpeedKmh || null), 1);

  const plan: PlanValues = {
    ...DEFAULT_PLAN,
    caloriesKcal: roundTo(mean(food.map((day) => day.caloriesKcal))),
    proteinG: roundTo(mean(food.map((day) => day.proteinG))),
    fatG: roundTo(mean(food.map((day) => day.fatG))),
    carbsG: roundTo(mean(food.map((day) => day.carbsG))),
    averageStepsPerDay: roundTo(mean(activityDays.map((day) => day.outsideWorkWalkingDistanceKm / PLANNING_ADAPTER_KM_PER_STEP)), -2),
    strengthDaysPerWeek: perWeek(strengthDays.length),
    strengthTrainingMinutes: strengthDays.length > 0 ? roundTo(mean(strengthDays)) : 0,
    otherTrainingDaysPerWeek: perWeek(otherDays.length),
    otherTrainingMinutes: otherDays.length > 0 ? roundTo(mean(otherDays)) : 0,
    plannedWork: workDays.length > 0,
    workDaysPerWeek: workDays.length > 0 ? Math.max(1, perWeek(workDays.length)) : DEFAULT_PLAN.workDaysPerWeek,
    workCategory: firstCategory === undefined ? DEFAULT_PLAN.workCategory : mode([firstCategory, ...knownCategories.slice(1)]),
    shiftHours: workIntervals.length > 0 ? roundTo(mean(workIntervals.map((interval) => interval.durationHours)), 1) : DEFAULT_PLAN.shiftHours,
    breakHours: workIntervals.length > 0
      ? roundTo(mean(workIntervals.map((interval) => interval.breakDurationHours ?? 0)), 2)
      : DEFAULT_PLAN.breakHours,
    ...(workWalkingDistanceKm === undefined ? {} : { workWalkingDistanceKm }),
    ...(workWalkingSpeedKmh === undefined ? {} : { workWalkingSpeedKmh }),
    ...(walkingSpeedKmh === undefined ? {} : { walkingSpeedKmh }),
  };
  return { status: "ok", plan, eligibleDays, windowDays, activityDays: activityDays.length };
}
