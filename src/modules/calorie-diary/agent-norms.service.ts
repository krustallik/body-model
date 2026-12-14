import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DIARY_TIMEZONE } from "./calorie-diary.range";
import { fibrePreferenceService, type FibrePreferenceDto } from "./fibre-preference.service";
import { nutritionGoalsService } from "./nutrition-goals.service";
import { resolveNutritionTargets, type NutritionTargets, type StoredNutritionGoals } from "./nutrition-goals";

/**
 * What an agent reads to know the owner's daily norms. Calories, protein, fat and carbs are the owner's own goals; fibre is
 * the computed reference. The agent always sees and accounts for fibre, so the norm is stated whether or not the owner
 * switched fibre tracking on for themselves; `shownToOwner` only says whether the owner sees it in the app.
 */
export type AgentNorms = {
  asOf: string;
  timezone: string;
  // The owner's goals as set; null when none were set (the agent must not invent targets).
  goals: StoredNutritionGoals | null;
  // Resolved daily targets in the units of an entry read. Null where a goal is not set, never zero.
  targets: { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null; fibreG: number | null };
  fibre: {
    targetG: number | null;
    referenceVersion: string | null;
    ageYears: number | null;
    shownToOwner: boolean;
    note: string;
  };
};

const FIBRE_NOTE = "Computed from the owner's sex and date of birth (IOM adequate intake). The agent always records fibre; the owner sees it only when they turned fibre tracking on.";
const FIBRE_UNAVAILABLE = "No fibre norm: it needs the owner's date of birth (age 1 or more) and, from age 9, sex.";

export function toAgentNorms(input: { today: string; goals: StoredNutritionGoals | null; fibre: FibrePreferenceDto | null }): AgentNorms {
  const targets: NutritionTargets = input.goals ? resolveNutritionTargets(input.goals) : { calorieKcal: null, proteinG: null, fatG: null, carbsG: null };
  const reference = input.fibre?.reference ?? null;
  return {
    asOf: input.today,
    timezone: DIARY_TIMEZONE,
    goals: input.goals && input.goals.mode !== null ? input.goals : null,
    targets: { caloriesKcal: targets.calorieKcal, proteinG: targets.proteinG, fatG: targets.fatG, carbsG: targets.carbsG, fibreG: reference?.grams ?? null },
    fibre: {
      targetG: reference?.grams ?? null,
      referenceVersion: reference?.version ?? null,
      ageYears: reference?.ageYears ?? null,
      shownToOwner: input.fibre?.fibreTracking === true,
      note: reference ? FIBRE_NOTE : FIBRE_UNAVAILABLE,
    },
  };
}

export class AgentNormsService {
  constructor(
    private readonly goals = nutritionGoalsService,
    private readonly fibre = fibrePreferenceService,
    private readonly today = todayInCalendarTimeZone,
  ) {}

  async get(profileId: number): Promise<AgentNorms> {
    const [goals, fibre] = await Promise.all([this.goals.get(profileId), this.fibre.get(profileId)]);
    return toAgentNorms({ today: this.today(), goals, fibre });
  }
}

export const agentNormsService = new AgentNormsService();
