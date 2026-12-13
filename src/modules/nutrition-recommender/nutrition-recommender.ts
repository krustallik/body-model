export const MACRO_ENERGY_KCAL_PER_GRAM = Object.freeze({ protein: 4, fat: 9, carbohydrate: 4 });
/** Retained product fallback from the existing default plan; it is not a personal energy estimate. */
export const DEFAULT_STARTING_CALORIES_KCAL = 2200;
/** Retained product fallback from the existing default plan; used only when weight is missing. */
export const DEFAULT_STARTING_PROTEIN_G = 150;
/** Product-rounded sedentary/maintenance protein heuristic; 0.8 approximates, but is not the exact, 0.83 g/kg EFSA PRI. */
export const APPROXIMATE_UNTRAINED_PROTEIN_PER_KG_G = 0.8;
/** Lower edge of the adult National Academies AMDR; a template distribution, not a clinical minimum. */
export const MIN_FAT_ENERGY_FRACTION = 0.2;
/** Product template preference, kept inside the adult 20–35% fat AMDR. */
export const PREFERRED_FAT_ENERGY_FRACTION = 0.25;
/** National Academies adult AMDR bounds (2005 DRI): protein 10–35% energy. */
export const ADULT_MIN_PROTEIN_ENERGY_FRACTION = 0.1;
export const ADULT_MAX_PROTEIN_ENERGY_FRACTION = 0.35;
/** Adult National Academies AMDR: carbohydrate 45–65% energy. */
export const ADULT_MIN_CARBOHYDRATE_ENERGY_FRACTION = 0.45;
export const ADULT_MAX_CARBOHYDRATE_ENERGY_FRACTION = 0.65;
/** Product guardrail only: it reports pace for review and never changes calories. */
export const LOSS_PACE_REVIEW_LIMIT_PER_WEEK = 0.01;
/** Product review heuristic informed by off-season bodybuilding guidance; not a general safe-rate limit. */
export const GAIN_PACE_REVIEW_LIMIT_PER_WEEK = 0.005;

/**
 * Fat-free-mass fraction of a typical adult. The literature protein ranges are per kg body weight for a
 * typical lean-to-average person; dividing by this fraction converts them to per kg fat-free mass so that
 * two people of equal weight but different body fat get different protein. Deliberately sex-independent.
 */
export const TYPICAL_FAT_FREE_MASS_FRACTION = 0.78;
/** Relative energy deficit at which the deficit adjustments reach their full size. */
export const FULL_DEFICIT_DEPTH = 0.2;
/** Planned energy within this fraction of expenditure is labelled maintenance. */
export const MAINTENANCE_BAND = 0.05;
/** Protein multiplier at full deficit by training class (retaining lean mass needs more protein when eating less). */
export const DEFICIT_PROTEIN_MULTIPLIER = Object.freeze({ resistance: 1.35, active: 1.3, sedentary: 1.5 });
/** Body-weight floor for protein at full deficit; below ~1.0 g/kg muscle loss is more likely in weight-loss trials. */
export const DEFICIT_MIN_PROTEIN_PER_KG_BODY_G = 1.0;
/** Guard on the composition-based protein: it may not stray more than this from the body-weight estimate. */
export const COMPOSITION_PROTEIN_RANGE = Object.freeze({ min: 0.7, max: 1.35 });
/** Goal-direction fallback balance used only when expenditure is unknown. */
export const ASSUMED_GOAL_DEFICIT = 0.15;
export const ASSUMED_GOAL_SURPLUS = 0.1;

export type NutritionRecommendationInput = {
  currentWeightKg?: number | null;
  /** Fat-free mass (weight minus fat mass). When missing, protein falls back to body weight. */
  fatFreeMassKg?: number | null;
  modeledTdeeKcalPerDay?: number | null;
  /** Expected daily expenditure under the planned activity; wins over the last modeled TDEE. */
  expectedExpenditureKcalPerDay?: number | null;
  modelEnergyStatus?: "available" | "limited";
  calibrationStatus?: "fully-calibrated" | "offset-only" | "insufficient-history" | "invalid-history" | "defaults-retained";
  strengthSessionsPerWeek?: number;
  otherTrainingSessionsPerWeek?: number;
  averageStepsPerDay?: number;
  workActivity?: { planned: boolean; daysPerWeek?: number };
  targetWeightKg?: number | null;
  targetDate?: string | null;
  latestModeledDate?: string | null;
  /** Optional profile metadata. Adult macro rules here do not use sex or height. */
  ageYears?: number | null;
  sex?: "female" | "male" | "other" | null;
  heightCm?: number | null;
};

export type NutritionLimitationCode =
  | "model-expenditure-unavailable"
  | "current-weight-unavailable"
  | "target-date-or-weight-incomplete"
  | "target-date-invalid"
  | "target-rate-review"
  | "adult-guidance-only"
  | "older-adult-guidance-not-modeled"
  | "body-composition-unavailable"
  | "energy-balance-from-goal-direction"
  | "invalid-input"
  | "protein-energy-bound";

export type EnergyBalanceLabel = "deficit" | "maintenance" | "surplus";
export type TrainingClass = "resistance" | "active" | "sedentary";

export type NutritionRecommendationDetail = {
  trainingClass: TrainingClass;
  energyBalance: EnergyBalanceLabel;
  /** (planned − expenditure) / expenditure; null when it could not be derived. */
  balanceFraction: number | null;
  proteinBasis: "fat-free-mass" | "body-weight";
  fatFreeMassKg: number | null;
  proteinPerKgFatFreeMass: number | null;
  proteinPerKgBodyWeight: number | null;
};

export type NutritionRecommendation = {
  nutrition: { caloriesKcal: number; proteinG: number; fatG: number; carbsG: number };
  basis: "model-tdee" | "product-fallback" | "solver-selected-calories";
  confidence: "model-anchored" | "approximate" | "fallback";
  limitations: NutritionLimitationCode[];
  detail: NutritionRecommendationDetail;
};

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function validDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00.000Z`).getTime();
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : null;
}

function targetRateNeedsReview(input: NutritionRecommendationInput): boolean | "invalid" | null {
  if (input.targetWeightKg == null && input.targetDate == null) return null;
  if (!isPositiveFinite(input.currentWeightKg) || !isPositiveFinite(input.targetWeightKg)
      || !input.latestModeledDate || !input.targetDate) return null;
  const start = validDate(input.latestModeledDate);
  const end = validDate(input.targetDate);
  if (start === null || end === null || end <= start) return "invalid";
  const days = (end - start) / 86_400_000;
  const weeklyRelativeChange = (input.targetWeightKg - input.currentWeightKg) / input.currentWeightKg * 7 / days;
  if (weeklyRelativeChange < 0) {
    // Loss limit reflects the upper end of the 0.5–1.0%/week athlete-prep discussion (Helms et al., PMID 24864135).
    return -weeklyRelativeChange > LOSS_PACE_REVIEW_LIMIT_PER_WEEK;
  }
  // Gain limit reflects the upper end of 0.25–0.5%/week novice/intermediate bodybuilder guidance
  // (Iraki et al., PMID 31247944); neither athlete threshold is a general clinical safe-rate limit.
  return weeklyRelativeChange > GAIN_PACE_REVIEW_LIMIT_PER_WEEK;
}

function usableFatFreeMass(input: NutritionRecommendationInput): number | null {
  const mass = input.fatFreeMassKg;
  if (!isPositiveFinite(mass) || !isPositiveFinite(input.currentWeightKg)) return null;
  const fraction = mass / input.currentWeightKg;
  // Reject implausible compositions (below 50% or above 97% fat-free) instead of trusting them.
  return fraction >= 0.5 && fraction <= 0.97 ? mass : null;
}

function recommendationLimitations(input: NutritionRecommendationInput, options: {
  modelAvailable: boolean;
  checkModelEnergy: boolean;
}): NutritionLimitationCode[] {
  const numericInputs = [input.currentWeightKg, input.fatFreeMassKg,
    ...(options.checkModelEnergy ? [input.modeledTdeeKcalPerDay] : []),
    input.strengthSessionsPerWeek, input.otherTrainingSessionsPerWeek, input.averageStepsPerDay,
    input.workActivity?.daysPerWeek, input.targetWeightKg, input.ageYears, input.heightCm];
  const invalidInput = numericInputs.some((value) => value != null && !Number.isFinite(value))
    || (input.sex != null && !["female", "male", "other"].includes(input.sex));
  const limitations: NutritionLimitationCode[] = [];
  if (invalidInput) limitations.push("invalid-input");
  if (options.checkModelEnergy && !options.modelAvailable) limitations.push("model-expenditure-unavailable");
  if (!isPositiveFinite(input.currentWeightKg)) limitations.push("current-weight-unavailable");
  if (input.ageYears != null && input.ageYears < 18) limitations.push("adult-guidance-only");
  // Older-adult expert guidance can recommend higher protein than the generic adult RDA;
  // do not silently present the general rule as age-tailored (e.g. PROT-AGE, PMID 23867520).
  if (input.ageYears != null && input.ageYears >= 65) limitations.push("older-adult-guidance-not-modeled");
  if (isPositiveFinite(input.currentWeightKg) && usableFatFreeMass(input) === null) limitations.push("body-composition-unavailable");

  const pace = targetRateNeedsReview(input);
  if (pace === true) limitations.push("target-rate-review");
  else if (pace === "invalid") limitations.push("target-date-invalid");
  else if ((input.targetWeightKg != null || input.targetDate != null)
      && (!isPositiveFinite(input.targetWeightKg) || !input.targetDate || !input.latestModeledDate)) {
    limitations.push("target-date-or-weight-incomplete");
  }
  return limitations;
}

function trainingClassOf(input: NutritionRecommendationInput): TrainingClass {
  if ((input.strengthSessionsPerWeek ?? 0) > 0) return "resistance";
  if ((input.otherTrainingSessionsPerWeek ?? 0) > 0) return "active";
  return "sedentary";
}

function usableExpenditure(input: NutritionRecommendationInput): number | null {
  if (isPositiveFinite(input.expectedExpenditureKcalPerDay)) return input.expectedExpenditureKcalPerDay;
  return isPositiveFinite(input.modeledTdeeKcalPerDay)
    && input.modelEnergyStatus !== "limited"
    && input.calibrationStatus !== "invalid-history"
    && input.calibrationStatus !== "insufficient-history"
    ? input.modeledTdeeKcalPerDay : null;
}

function energyBalanceOf(
  input: NutritionRecommendationInput,
  caloriesKcal: number,
  expenditureKcal: number | null,
  limitations: NutritionLimitationCode[],
): number {
  if (expenditureKcal !== null) return (caloriesKcal - expenditureKcal) / expenditureKcal;
  // Without expenditure, only the direction of the goal says whether the plan is a deficit or surplus.
  if (isPositiveFinite(input.currentWeightKg) && isPositiveFinite(input.targetWeightKg)
      && input.targetWeightKg !== input.currentWeightKg) {
    limitations.push("energy-balance-from-goal-direction");
    return input.targetWeightKg < input.currentWeightKg ? -ASSUMED_GOAL_DEFICIT : ASSUMED_GOAL_SURPLUS;
  }
  return 0;
}

function macroTargetsAtCalories(
  input: NutritionRecommendationInput,
  caloriesKcal: number,
  expenditureKcal: number | null,
  limitations: NutritionLimitationCode[],
): { proteinG: number; fatG: number; carbsG: number; detail: NutritionRecommendationDetail } {
  const trainingClass = trainingClassOf(input);
  // Maintenance protein per kg body weight. Resistance training: 1.6 g/kg/day is within the ISSN 1.4–2.0 range
  // (DOI 10.1186/s12970-017-0177-8) and near the Morton meta-analysis breakpoint (PMID 28698222; 1.62, 95% CI 1.03–2.20).
  // Other exercise uses the ISSN lower bound. Sedentary uses 0.8, rounded from EFSA's 0.83 g/kg PRI
  // (EFSA DOI 10.2903/j.efsa.2012.2557).
  const baseProteinPerKgBody = trainingClass === "resistance" ? 1.6
    : trainingClass === "active" ? 1.4 : APPROXIMATE_UNTRAINED_PROTEIN_PER_KG_G;

  const balance = energyBalanceOf(input, caloriesKcal, expenditureKcal, limitations);
  const deficitStrength = Math.min(1, Math.max(0, -balance) / FULL_DEFICIT_DEPTH);

  const weightKg = isPositiveFinite(input.currentWeightKg) ? input.currentWeightKg : null;
  const fatFreeMassKg = usableFatFreeMass(input);
  let maintenanceProteinG: number;
  if (weightKg === null) maintenanceProteinG = DEFAULT_STARTING_PROTEIN_G;
  else if (fatFreeMassKg !== null) {
    const bodyWeightBased = baseProteinPerKgBody * weightKg;
    const compositionBased = baseProteinPerKgBody / TYPICAL_FAT_FREE_MASS_FRACTION * fatFreeMassKg;
    maintenanceProteinG = Math.min(bodyWeightBased * COMPOSITION_PROTEIN_RANGE.max,
      Math.max(bodyWeightBased * COMPOSITION_PROTEIN_RANGE.min, compositionBased));
  } else maintenanceProteinG = baseProteinPerKgBody * weightKg;

  // Deficit: more protein to defend lean mass (ISSN: 2.3–3.1 g/kg lean mass for lean, resistance-trained people
  // in hypocaloric phases; weight-loss trials: <1.0 g/kg body weight is associated with muscle loss).
  // Maintenance and surplus share one protein amount: past the ~1.6 g/kg breakpoint extra intake adds little.
  let rawProteinG = maintenanceProteinG * (1 + (DEFICIT_PROTEIN_MULTIPLIER[trainingClass] - 1) * deficitStrength);
  if (weightKg !== null) rawProteinG = Math.max(rawProteinG, DEFICIT_MIN_PROTEIN_PER_KG_BODY_G * weightKg * deficitStrength);

  const proteinMinG = caloriesKcal * ADULT_MIN_PROTEIN_ENERGY_FRACTION / MACRO_ENERGY_KCAL_PER_GRAM.protein;
  const proteinMaxG = caloriesKcal * ADULT_MAX_PROTEIN_ENERGY_FRACTION / MACRO_ENERGY_KCAL_PER_GRAM.protein;
  const proteinG = roundTo(Math.min(proteinMaxG, Math.max(proteinMinG, rawProteinG)), 6);
  if (proteinG !== roundTo(rawProteinG, 6)) limitations.push("protein-energy-bound");

  // Fat: a stable amount at maintenance and in surplus (a fixed share of expenditure, so extra calories do not
  // inflate it); shrinks to the 20% AMDR floor as the deficit deepens. Carbohydrate takes whatever remains,
  // so a surplus lands in carbohydrate.
  const proteinKcal = proteinG * MACRO_ENERGY_KCAL_PER_GRAM.protein;
  const fatMinG = caloriesKcal * MIN_FAT_ENERGY_FRACTION / MACRO_ENERGY_KCAL_PER_GRAM.fat;
  const stableFatG = PREFERRED_FAT_ENERGY_FRACTION * (expenditureKcal ?? caloriesKcal) / MACRO_ENERGY_KCAL_PER_GRAM.fat;
  const fatMaxG = Math.max(fatMinG, Math.min(
    caloriesKcal * 0.35 / MACRO_ENERGY_KCAL_PER_GRAM.fat,
    (caloriesKcal * (1 - ADULT_MIN_CARBOHYDRATE_ENERGY_FRACTION) - proteinKcal) / MACRO_ENERGY_KCAL_PER_GRAM.fat,
  ));
  const fatG = roundTo(Math.min(fatMaxG, Math.max(fatMinG, stableFatG + (fatMinG - stableFatG) * deficitStrength)), 6);
  const carbsG = roundTo(Math.max(0, (caloriesKcal - proteinKcal - fatG * MACRO_ENERGY_KCAL_PER_GRAM.fat)
    / MACRO_ENERGY_KCAL_PER_GRAM.carbohydrate), 6);

  const energyBalance: EnergyBalanceLabel = balance <= -MAINTENANCE_BAND ? "deficit"
    : balance >= MAINTENANCE_BAND ? "surplus" : "maintenance";
  return {
    proteinG, fatG, carbsG,
    detail: {
      trainingClass,
      energyBalance,
      balanceFraction: Number.isFinite(balance) ? roundTo(balance, 4) : null,
      proteinBasis: fatFreeMassKg !== null ? "fat-free-mass" : "body-weight",
      fatFreeMassKg,
      proteinPerKgFatFreeMass: fatFreeMassKg !== null ? roundTo(proteinG / fatFreeMassKg, 2) : null,
      proteinPerKgBodyWeight: weightKg !== null ? roundTo(proteinG / weightKg, 2) : null,
    },
  };
}

/**
 * Deterministic starter template. Current modeled TDEE anchors energy; activity is deliberately not
 * added again because the model expenditure already reflects the modeled activity history.
 * Goal target/date only emit a review limitation; the target solver owns calorie search.
 */
export function recommendNutrition(input: NutritionRecommendationInput): NutritionRecommendation {
  const usableTdee = usableExpenditure(input);
  const modelAvailable = usableTdee !== null;
  const caloriesKcal = Math.round(usableTdee ?? DEFAULT_STARTING_CALORIES_KCAL);
  const limitations = recommendationLimitations(input, { modelAvailable, checkModelEnergy: true });
  const { detail, ...macros } = macroTargetsAtCalories(input, caloriesKcal, modelAvailable ? caloriesKcal : null, limitations);

  const qualitySignalsUsable = modelAvailable && isPositiveFinite(input.currentWeightKg)
    && input.ageYears !== undefined && input.ageYears !== null && input.ageYears >= 18
    && input.calibrationStatus === "fully-calibrated";
  return {
    nutrition: { caloriesKcal, ...macros },
    basis: modelAvailable ? "model-tdee" : "product-fallback",
    confidence: !modelAvailable ? "fallback" : qualitySignalsUsable && limitations.length === 0
      ? "model-anchored" : "approximate",
    limitations,
    detail,
  };
}

/**
 * Derives the macro recommendation from calories selected by the goal solver.
 * Protein follows the energy balance of those calories against expected expenditure (more in a deficit,
 * stable at maintenance and surplus); fat is stable except in a deficit; carbohydrate is the remainder.
 */
export function recommendNutritionAtCalories(
  input: NutritionRecommendationInput,
  caloriesKcal: number,
): NutritionRecommendation {
  if (!Number.isFinite(caloriesKcal) || caloriesKcal <= 0) {
    throw new RangeError("solver-selected calories must be finite and positive");
  }
  const limitations = recommendationLimitations(input, { modelAvailable: true, checkModelEnergy: false });
  const { detail, ...macros } = macroTargetsAtCalories(input, caloriesKcal, usableExpenditure(input), limitations);
  const qualitySignalsUsable = isPositiveFinite(input.currentWeightKg)
    && input.ageYears !== undefined && input.ageYears !== null && input.ageYears >= 18
    && input.calibrationStatus === "fully-calibrated";
  return {
    nutrition: { caloriesKcal, ...macros },
    basis: "solver-selected-calories",
    confidence: !isPositiveFinite(input.currentWeightKg) ? "fallback"
      : qualitySignalsUsable && limitations.length === 0 ? "model-anchored" : "approximate",
    limitations,
    detail,
  };
}
