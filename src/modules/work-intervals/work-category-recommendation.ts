import type { OccupationalCategory } from "@/model/occupational-activity";

export type WorkCategoryAnswers = {
  movement: "stationary" | "some-walking" | "continuous" | "unsure";
  posture: "stable" | "reaching-bending" | "active-varied" | "unsure";
  effort: "low" | "repeated-light" | "repeated-demanding" | "unsure";
  handling: "none-or-occasional-light" | "frequent-light" | "repeated-moderate" | "unsure";
};

export type WorkCategoryRecommendation = {
  category: OccupationalCategory;
  /** How many of the four questions carried information (not "unsure"). */
  answered: number;
  /** True when every question was answered, so nothing was inferred from missing input. */
  complete: boolean;
};

/**
 * Every answer is an ordinal 0..2 intensity. Effort and handling weigh more than
 * movement and posture because they separate the load-bearing categories. These
 * weights are anchored so the four unambiguous patterns map to their category:
 * all-lowest → very light, light handling → light handling, continuous light
 * whole-body work → active light, demanding effort with moderate loads → moderate.
 */
const WEIGHTS = { movement: 2, posture: 2, effort: 3, handling: 3 } as const;

const LEVELS = {
  movement: { stationary: 0, "some-walking": 1, continuous: 2 },
  posture: { stable: 0, "reaching-bending": 1, "active-varied": 2 },
  effort: { low: 0, "repeated-light": 1, "repeated-demanding": 2 },
  handling: { "none-or-occasional-light": 0, "frequent-light": 1, "repeated-moderate": 2 },
} as const;

const UNANSWERED_LEVEL = 0.5;
const KEYS = ["movement", "posture", "effort", "handling"] as const;

function levelOf(key: (typeof KEYS)[number], answer: string): number | null {
  const table = LEVELS[key] as Record<string, number>;
  return answer in table ? table[answer]! : null;
}

/**
 * Always returns one of the four supported categories. "Not sure" answers are left
 * out and replaced by a neutral low prior, so partial or mixed answers still
 * produce the closest typical-shift category instead of a refusal.
 */
export function recommendWorkCategoryDetailed(answers: WorkCategoryAnswers): WorkCategoryRecommendation {
  let score = 0;
  let answered = 0;
  for (const key of KEYS) {
    const level = levelOf(key, answers[key]);
    if (level === null) {
      // A missing answer counts as a low-to-middle prior, so it neither inflates
      // nor erases what the answered questions already say.
      score += UNANSWERED_LEVEL * WEIGHTS[key];
      continue;
    }
    answered += 1;
    score += level * WEIGHTS[key];
  }
  const equivalent = score;

  let category: OccupationalCategory;
  if (equivalent <= 2) category = "standingLight";
  else if (equivalent <= 10) category = "manualLight";
  else if (equivalent <= 15) category = "standingLightModerate";
  else category = "manualModerate";

  const demandingEffort = answers.effort === "repeated-demanding";
  const moderateLoads = answers.handling === "repeated-moderate";
  if (demandingEffort && moderateLoads) category = "manualModerate";
  else if ((demandingEffort || moderateLoads)
      && (category === "standingLight" || category === "manualLight")) category = "standingLightModerate";

  return { category, answered, complete: answered === KEYS.length };
}

export function recommendWorkCategory(answers: WorkCategoryAnswers): OccupationalCategory {
  return recommendWorkCategoryDetailed(answers).category;
}
