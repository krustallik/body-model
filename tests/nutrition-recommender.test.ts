import { describe, expect, it } from "vitest";
import {
  ADULT_MAX_PROTEIN_ENERGY_FRACTION,
  ADULT_MAX_CARBOHYDRATE_ENERGY_FRACTION,
  ADULT_MIN_CARBOHYDRATE_ENERGY_FRACTION,
  ADULT_MIN_PROTEIN_ENERGY_FRACTION,
  APPROXIMATE_UNTRAINED_PROTEIN_PER_KG_G,
  DEFAULT_STARTING_CALORIES_KCAL,
  GAIN_PACE_REVIEW_LIMIT_PER_WEEK,
  MIN_FAT_ENERGY_FRACTION,
  LOSS_PACE_REVIEW_LIMIT_PER_WEEK,
  MACRO_ENERGY_KCAL_PER_GRAM,
  recommendNutrition,
  recommendNutritionAtCalories,
  type NutritionRecommendationInput,
} from "@/modules/nutrition-recommender/nutrition-recommender";

const supported: NutritionRecommendationInput = {
  currentWeightKg: 80,
  fatFreeMassKg: 62.4, // exactly the 78% reference fraction, so protein equals the body-weight rule
  modeledTdeeKcalPerDay: 2500,
  modelEnergyStatus: "available",
  calibrationStatus: "fully-calibrated",
  ageYears: 35,
  sex: "female",
  heightCm: 170,
  strengthSessionsPerWeek: 3,
  otherTrainingSessionsPerWeek: 0,
  averageStepsPerDay: 8000,
  targetWeightKg: 80,
  targetDate: "2026-11-22",
  latestModeledDate: "2026-08-24",
};

function energy(nutrition: ReturnType<typeof recommendNutrition>["nutrition"]): number {
  return nutrition.proteinG * MACRO_ENERGY_KCAL_PER_GRAM.protein
    + nutrition.fatG * MACRO_ENERGY_KCAL_PER_GRAM.fat
    + nutrition.carbsG * MACRO_ENERGY_KCAL_PER_GRAM.carbohydrate;
}

describe("deterministic nutrition recommender", () => {
  it("returns deterministic output for identical input", () => {
    expect(recommendNutrition(supported)).toEqual(recommendNutrition(supported));
  });

  it("uses calibrated model TDEE as maintenance energy and uses resistance training for a protein starting point", () => {
    const result = recommendNutrition(supported);
    expect(result.nutrition.caloriesKcal).toBe(2500);
    expect(result.nutrition.proteinG).toBe(128);
    expect(result.basis).toBe("model-tdee");
    expect(result.confidence).toBe("model-anchored");
  });

  it("rebuilds macros at the solver-selected calories instead of scaling the reference template", () => {
    const result = recommendNutritionAtCalories(supported, 2100.5);
    expect(result.basis).toBe("solver-selected-calories");
    expect(result.nutrition.caloriesKcal).toBe(2100.5);
    // 2100.5 kcal against 2500 kcal expenditure is a ~16% deficit, so protein is above the 128 g maintenance value.
    expect(result.nutrition.proteinG).toBeGreaterThan(128);
    expect(result.detail.energyBalance).toBe("deficit");
    expect(Math.abs(energy(result.nutrition) - 2100.5)).toBeLessThan(0.001);
    expect(result.nutrition.fatG * 9 / 2100.5).toBeGreaterThanOrEqual(MIN_FAT_ENERGY_FRACTION - 0.001);
    expect(result.nutrition.fatG * 9 / 2100.5).toBeLessThan(0.25);
    expect(result.nutrition.carbsG * 4 / 2100.5).toBeGreaterThanOrEqual(ADULT_MIN_CARBOHYDRATE_ENERGY_FRACTION - 0.001);
    expect(result.nutrition.carbsG * 4 / 2100.5).toBeLessThanOrEqual(ADULT_MAX_CARBOHYDRATE_ENERGY_FRACTION + 0.001);
  });

  it("rejects a missing or invalid solver calorie center instead of applying the old template", () => {
    expect(() => recommendNutritionAtCalories(supported, 0)).toThrow(/finite and positive/i);
    expect(() => recommendNutritionAtCalories(supported, Number.NaN)).toThrow(/finite and positive/i);
  });

  it("does not translate loss/gain weight and dates into a calorie deficit or surplus", () => {
    const maintenance = recommendNutrition(supported);
    const loss = recommendNutrition({ ...supported, targetWeightKg: 70 });
    const gain = recommendNutrition({ ...supported, targetWeightKg: 82 });
    expect(loss.nutrition).toEqual(maintenance.nutrition);
    expect(gain.nutrition).toEqual(maintenance.nutrition);
    expect(gain.limitations).not.toContain("target-rate-review");
  });

  it("flags an aggressive rate as a review limitation while keeping the bounded maintenance template", () => {
    const ordinary = recommendNutrition({
      ...supported, currentWeightKg: 70, targetWeightKg: 69.31,
      latestModeledDate: "2026-08-24", targetDate: "2026-08-31",
    });
    const fast = recommendNutrition({
      ...supported, currentWeightKg: 70, targetWeightKg: 69.29,
      latestModeledDate: "2026-08-24", targetDate: "2026-08-31",
    });
    expect(ordinary.limitations).not.toContain("target-rate-review");
    expect(fast.limitations).toContain("target-rate-review");
    expect(fast.nutrition.caloriesKcal).toBe(2500);
  });

  it("flags rapid gain using an athlete-derived product review threshold without creating a surplus", () => {
    const atBoundary = recommendNutrition({
      ...supported, currentWeightKg: 100, targetWeightKg: 100.5,
      latestModeledDate: "2026-08-24", targetDate: "2026-08-31",
    });
    const aboveBoundary = recommendNutrition({
      ...supported, currentWeightKg: 100, targetWeightKg: 100.51,
      latestModeledDate: "2026-08-24", targetDate: "2026-08-31",
    });
    expect(atBoundary.limitations).not.toContain("target-rate-review");
    expect(aboveBoundary.limitations).toContain("target-rate-review");
    expect(aboveBoundary.nutrition.caloriesKcal).toBe(2500);
  });

  it("works without target date or target weight", () => {
    const result = recommendNutrition({ ...supported, targetDate: null, targetWeightKg: null });
    expect(result.nutrition.caloriesKcal).toBe(2500);
    expect(result.limitations).not.toContain("target-date-or-weight-incomplete");
  });

  it("reports incomplete target context without blocking an otherwise valid template", () => {
    const result = recommendNutrition({ ...supported, targetDate: null, targetWeightKg: 75 });
    expect(result.limitations).toContain("target-date-or-weight-incomplete");
    expect(result.nutrition.caloriesKcal).toBe(2500);
  });

  it("reports a missing target weight when the caller supplied only a date", () => {
    const result = recommendNutrition({ ...supported, targetWeightKg: null, targetDate: "2026-11-22" });
    expect(result.limitations).toContain("target-date-or-weight-incomplete");
  });

  it.each([
    { modelEnergyStatus: "limited" as const, modeledTdeeKcalPerDay: 2500 },
    { modelEnergyStatus: "available" as const, modeledTdeeKcalPerDay: null },
    { modelEnergyStatus: "available" as const, modeledTdeeKcalPerDay: Number.NaN },
    { modelEnergyStatus: "available" as const, modeledTdeeKcalPerDay: Number.POSITIVE_INFINITY },
    { modelEnergyStatus: "available" as const, modeledTdeeKcalPerDay: -1 },
  ])("falls back and identifies unavailable or invalid model expenditure %#", (energyInput) => {
    const result = recommendNutrition({ ...supported, ...energyInput });
    expect(result.nutrition.caloriesKcal).toBe(DEFAULT_STARTING_CALORIES_KCAL);
    expect(result.basis).toBe("product-fallback");
    expect(result.confidence).toBe("fallback");
    expect(result.limitations).toContain("model-expenditure-unavailable");
  });

  it("uses the non-resistance branch when strength training is zero", () => {
    const noStrength = recommendNutrition({ ...supported, strengthSessionsPerWeek: 0 });
    expect(noStrength.nutrition.proteinG).toBe(64);
    const strength = recommendNutrition(supported);
    expect(strength.nutrition.proteinG).toBeGreaterThan(noStrength.nutrition.proteinG);
  });

  it("applies the exercising protein starting point for other training", () => {
    const result = recommendNutrition({ ...supported, strengthSessionsPerWeek: 0, otherTrainingSessionsPerWeek: 3 });
    expect(result.nutrition.proteinG).toBe(112);
  });

  it("does not add steps or work calories a second time on top of model TDEE", () => {
    const quiet = recommendNutrition({ ...supported, averageStepsPerDay: 0, workActivity: { planned: false } });
    const active = recommendNutrition({
      ...supported, averageStepsPerDay: 30_000, workActivity: { planned: true, daysPerWeek: 6 },
    });
    expect(active.nutrition).toEqual(quiet.nutrition);
  });

  it("keeps macros energy-consistent and enforces the literature-derived protein/fat distribution bounds", () => {
    for (const result of [
      recommendNutrition(supported),
      recommendNutrition({ ...supported, modeledTdeeKcalPerDay: 1100, currentWeightKg: 180, strengthSessionsPerWeek: 7 }),
      recommendNutrition({ ...supported, modeledTdeeKcalPerDay: 4300, currentWeightKg: 45, strengthSessionsPerWeek: 0 }),
      recommendNutrition({ ...supported, modeledTdeeKcalPerDay: 1, currentWeightKg: 2000 }),
    ]) {
      const macros = result.nutrition;
      expect(Object.values(macros).every(Number.isFinite)).toBe(true);
      expect(macros.proteinG).toBeGreaterThanOrEqual(0);
      expect(macros.fatG).toBeGreaterThanOrEqual(0);
      expect(macros.carbsG).toBeGreaterThanOrEqual(0);
      expect(Math.abs(energy(macros) - macros.caloriesKcal)).toBeLessThan(2);
      const proteinFraction = macros.proteinG * 4 / macros.caloriesKcal;
      expect(proteinFraction).toBeGreaterThanOrEqual(ADULT_MIN_PROTEIN_ENERGY_FRACTION - 0.001);
      expect(proteinFraction).toBeLessThanOrEqual(ADULT_MAX_PROTEIN_ENERGY_FRACTION + 0.001);
      const fatFraction = macros.fatG * 9 / macros.caloriesKcal;
      const carbFraction = macros.carbsG * 4 / macros.caloriesKcal;
      expect(fatFraction).toBeGreaterThanOrEqual(MIN_FAT_ENERGY_FRACTION - 0.001);
      expect(fatFraction).toBeLessThanOrEqual(0.35 + 0.001);
      expect(carbFraction).toBeGreaterThanOrEqual(ADULT_MIN_CARBOHYDRATE_ENERGY_FRACTION - 0.001);
      expect(carbFraction).toBeLessThanOrEqual(ADULT_MAX_CARBOHYDRATE_ENERGY_FRACTION + 0.001);
      expect(macros.carbsG).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns a structured limitation when the evidence-based per-kg protein target meets the adult AMDR cap", () => {
    const result = recommendNutrition({ ...supported, modeledTdeeKcalPerDay: 1200, currentWeightKg: 180 });
    expect(result.nutrition.proteinG).toBeCloseTo(1200 * ADULT_MAX_PROTEIN_ENERGY_FRACTION / 4, 6);
    expect(result.limitations).toContain("protein-energy-bound");
    expect(result.nutrition.carbsG).toBeGreaterThanOrEqual(0);
  });

  it("marks missing weight and low-confidence model data as approximate/fallback", () => {
    const missingWeight = recommendNutrition({ ...supported, currentWeightKg: null });
    const limitedCalibration = recommendNutrition({ ...supported, calibrationStatus: "defaults-retained" });
    expect(missingWeight.limitations).toContain("current-weight-unavailable");
    expect(missingWeight.confidence).toBe("approximate");
    expect(limitedCalibration.confidence).toBe("approximate");
  });

  it("surfaces invalid numeric input and invalid target dates", () => {
    const invalidNumber = recommendNutrition({ ...supported, averageStepsPerDay: Number.NaN });
    const invalidDate = recommendNutrition({ ...supported, targetDate: "2026-02-30" });
    expect(invalidNumber.limitations).toContain("invalid-input");
    expect(invalidDate.limitations).toContain("target-date-invalid");
  });

  it("keeps adult recommendations independent of sex and height metadata", () => {
    const base = recommendNutrition(supported);
    const metadataChanged = recommendNutrition({ ...supported, sex: "male", heightCm: 195 });
    expect(metadataChanged.nutrition).toEqual(base.nutrition);
  });

  it("labels 0.8 g/kg as a product-rounded approximation of EFSA 0.83", () => {
    expect(APPROXIMATE_UNTRAINED_PROTEIN_PER_KG_G).toBe(0.8);
    const result = recommendNutrition({ ...supported, strengthSessionsPerWeek: 0, otherTrainingSessionsPerWeek: 0 });
    expect(result.nutrition.proteinG).toBe(64);
    expect(result.limitations).not.toContain("body-composition-unavailable");
  });

  describe("body composition", () => {
    const base = { ...supported, targetWeightKg: null, targetDate: null };

    it("uses fat-free mass: a leaner person gets more protein than a fatter one of the same weight", () => {
      const lean = recommendNutrition({ ...base, fatFreeMassKg: 70 });
      const fat = recommendNutrition({ ...base, fatFreeMassKg: 52 });
      expect(lean.detail.proteinBasis).toBe("fat-free-mass");
      expect(lean.nutrition.proteinG).toBeGreaterThan(128);
      expect(fat.nutrition.proteinG).toBeLessThan(128);
      expect(lean.nutrition.proteinG).toBeGreaterThan(fat.nutrition.proteinG);
    });

    it("keeps composition-based protein within a guard band of the body-weight estimate", () => {
      const veryLean = recommendNutrition({ ...base, fatFreeMassKg: 77 });
      const veryFat = recommendNutrition({ ...base, fatFreeMassKg: 41 });
      expect(veryLean.nutrition.proteinG).toBeLessThanOrEqual(128 * 1.35 + 0.001);
      expect(veryFat.nutrition.proteinG).toBeGreaterThanOrEqual(128 * 0.7 - 0.001);
    });

    it("falls back to body weight and says so when composition is missing or implausible", () => {
      for (const fatFreeMassKg of [null, undefined, 20, 79.5]) {
        const result = recommendNutrition({ ...base, fatFreeMassKg });
        expect(result.detail.proteinBasis).toBe("body-weight");
        expect(result.nutrition.proteinG).toBe(128);
        expect(result.limitations).toContain("body-composition-unavailable");
        expect(result.confidence).toBe("approximate");
      }
    });

    it("does not report the old body-composition limitation when composition is used", () => {
      const result = recommendNutrition(base);
      expect(result.limitations).not.toContain("body-composition-unavailable");
      expect(result.detail.proteinPerKgFatFreeMass).toBeCloseTo(128 / 62.4, 1);
    });
  });

  describe("energy balance", () => {
    const at = (calories: number, extra: Partial<NutritionRecommendationInput> = {}) =>
      recommendNutritionAtCalories({ ...supported, targetWeightKg: null, targetDate: null, ...extra }, calories);

    it("labels deficit, maintenance and surplus from calories against expected expenditure", () => {
      expect(at(2000).detail.energyBalance).toBe("deficit");
      expect(at(2450).detail.energyBalance).toBe("maintenance");
      expect(at(2550).detail.energyBalance).toBe("maintenance");
      expect(at(3000).detail.energyBalance).toBe("surplus");
    });

    it("raises protein in a deficit and keeps it steady at maintenance and in a surplus", () => {
      const deficit = at(2000);
      const maintenance = at(2500);
      const surplus = at(3000);
      expect(maintenance.nutrition.proteinG).toBeCloseTo(128, 3);
      expect(surplus.nutrition.proteinG).toBeCloseTo(maintenance.nutrition.proteinG, 3);
      expect(deficit.nutrition.proteinG).toBeGreaterThan(maintenance.nutrition.proteinG * 1.2);
    });

    it("grows protein with the depth of the deficit up to a cap", () => {
      const shallow = at(2375).nutrition.proteinG;
      const medium = at(2250).nutrition.proteinG;
      const deep = at(2000).nutrition.proteinG;
      expect(shallow).toBeLessThan(medium);
      expect(medium).toBeLessThan(deep);
      // The adjustment saturates at a 20% deficit: a 33% deficit asks for no more than a 20% one.
      const atFullDepth = at(2400, { expectedExpenditureKcalPerDay: 3000 }).nutrition.proteinG;
      const beyond = at(2000, { expectedExpenditureKcalPerDay: 3000 }).nutrition.proteinG;
      expect(beyond).toBeCloseTo(atFullDepth, 3);
    });

    it("gives resistance-trained people the most protein and sedentary people the least at the same deficit", () => {
      const sedentary = at(2000, { strengthSessionsPerWeek: 0, otherTrainingSessionsPerWeek: 0 }).nutrition.proteinG;
      const active = at(2000, { strengthSessionsPerWeek: 0, otherTrainingSessionsPerWeek: 3 }).nutrition.proteinG;
      const resistance = at(2000).nutrition.proteinG;
      expect(resistance).toBeGreaterThan(active);
      expect(active).toBeGreaterThan(sedentary);
      // Even sedentary people keep at least ~1 g/kg body weight in a real deficit (<1 g/kg risks muscle loss).
      expect(sedentary).toBeGreaterThanOrEqual(80 - 0.001);
    });

    it("keeps fat steady at maintenance and in a surplus and sends extra energy to carbohydrate", () => {
      const maintenance = at(2500);
      const surplus = at(3000);
      expect(surplus.nutrition.fatG).toBeCloseTo(maintenance.nutrition.fatG, 3);
      expect(surplus.nutrition.carbsG - maintenance.nutrition.carbsG).toBeCloseTo(500 / 4, 1);
    });

    it("drops fat toward the 20% floor in a deficit so carbohydrate keeps most of the energy", () => {
      const maintenance = at(2500);
      const deficit = at(2000);
      expect(deficit.nutrition.fatG).toBeLessThan(maintenance.nutrition.fatG);
      expect(deficit.nutrition.fatG * 9 / 2000).toBeGreaterThanOrEqual(MIN_FAT_ENERGY_FRACTION - 0.001);
      expect(deficit.nutrition.carbsG * 4 / 2000).toBeGreaterThan(0.4);
    });

    it("prefers the plan's expected expenditure over the last modeled TDEE", () => {
      const withLastTdee = at(2500);
      const withPlanned = at(2500, { expectedExpenditureKcalPerDay: 3000 });
      expect(withLastTdee.detail.energyBalance).toBe("maintenance");
      expect(withPlanned.detail.energyBalance).toBe("deficit");
      expect(withPlanned.nutrition.proteinG).toBeGreaterThan(withLastTdee.nutrition.proteinG);
    });

    it("infers the direction from the goal only when expenditure is unknown, and says so", () => {
      const unknown = { modeledTdeeKcalPerDay: null, expectedExpenditureKcalPerDay: null };
      const loss = at(2000, { ...unknown, targetWeightKg: 75 });
      const gain = at(2000, { ...unknown, targetWeightKg: 85 });
      const none = at(2000, unknown);
      expect(loss.detail.energyBalance).toBe("deficit");
      expect(gain.detail.energyBalance).toBe("surplus");
      expect(none.detail.energyBalance).toBe("maintenance");
      expect(loss.limitations).toContain("energy-balance-from-goal-direction");
      expect(none.limitations).not.toContain("energy-balance-from-goal-direction");
    });

    it("keeps every macro energy-consistent and inside adult bounds across the balance range", () => {
      for (const calories of [1200, 1600, 2000, 2400, 2500, 2800, 3500, 4500]) {
        for (const extra of [{}, { strengthSessionsPerWeek: 0 }, { fatFreeMassKg: 50 }, { fatFreeMassKg: null }]) {
          const { nutrition } = at(calories, extra);
          expect(Math.abs(energy(nutrition) - calories)).toBeLessThan(2);
          expect(nutrition.proteinG * 4 / calories).toBeGreaterThanOrEqual(ADULT_MIN_PROTEIN_ENERGY_FRACTION - 0.001);
          expect(nutrition.proteinG * 4 / calories).toBeLessThanOrEqual(ADULT_MAX_PROTEIN_ENERGY_FRACTION + 0.001);
          expect(nutrition.fatG * 9 / calories).toBeGreaterThanOrEqual(MIN_FAT_ENERGY_FRACTION - 0.001);
          expect(nutrition.carbsG).toBeGreaterThanOrEqual(0);
        }
      }
    });
  });

  it("labels under-18 input outside this adult recommendation domain", () => {
    const result = recommendNutrition({ ...supported, ageYears: 17 });
    expect(result.limitations).toContain("adult-guidance-only");
    expect(result.confidence).toBe("approximate");
  });

  it("surfaces older-adult protein guidance as an unmodeled limitation instead of silently applying a tailored rule", () => {
    const result = recommendNutrition({ ...supported, ageYears: 65 });
    expect(result.limitations).toContain("older-adult-guidance-not-modeled");
    expect(result.confidence).toBe("approximate");
  });

  it("keeps the target-rate product guardrail exactly at one percent per week", () => {
    expect(LOSS_PACE_REVIEW_LIMIT_PER_WEEK).toBe(0.01);
    expect(GAIN_PACE_REVIEW_LIMIT_PER_WEEK).toBe(0.005);
  });
});
