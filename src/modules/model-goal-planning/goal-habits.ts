import type { RecentHabitsSummary } from "@/modules/model-forecast/recent-habits";
import { DEFAULT_PLAN, type PlanValues } from "@/modules/planning-scenario/planning-scenario";

/** Everything in a plan except the food, which the goal calculation finds itself. */
export type ActivityPlan = Omit<PlanValues, "caloriesKcal" | "proteinG" | "fatG" | "carbsG">;

/** The fields the goal form shows and the general template fills. */
const FORM_FIELDS = [
  "averageStepsPerDay", "strengthDaysPerWeek", "strengthTrainingMinutes", "otherTrainingDaysPerWeek", "otherTrainingMinutes",
  "plannedWork", "workDaysPerWeek", "workCategory", "shiftHours", "breakHours",
] as const satisfies readonly (keyof ActivityPlan)[];

/** Plus the walking that only recent days know. */
const ACTIVITY_FIELDS = [
  ...FORM_FIELDS, "workWalkingDistanceKm", "workWalkingSpeedKmh", "walkingSpeedKmh",
] as const satisfies readonly (keyof ActivityPlan)[];

export function sameActivity(left: ActivityPlan, right: ActivityPlan): boolean {
  return ACTIVITY_FIELDS.every((field) => left[field] === right[field]);
}

/** True for the general template (8,000 steps, three strength sessions, no work), which describes nobody in particular. */
export function isTemplateActivity(plan: ActivityPlan): boolean {
  return FORM_FIELDS.every((field) => plan[field] === DEFAULT_PLAN[field]);
}

/** The same habits the forecast starts from; null while there are too few complete days or the request fails. */
export async function loadHabitActivity(signal: AbortSignal): Promise<ActivityPlan | null> {
  try {
    const response = await fetch("/api/forecast/recent-habits", { cache: "no-store", signal });
    if (!response.ok) return null;
    const summary = await response.json() as RecentHabitsSummary;
    if (summary?.status !== "ok") return null;
    return Object.fromEntries(ACTIVITY_FIELDS
      .filter((field) => summary.plan[field] !== undefined)
      .map((field) => [field, summary.plan[field]])) as ActivityPlan;
  } catch {
    return null;
  }
}
