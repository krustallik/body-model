import { describe, expect, it } from "vitest";
import {
  aggregateDiaryNutritionV1, DIARY_NUTRITION_ROW_SELECT, selectNutritionSourceV1,
  type DiaryNutritionRowV1, type NutritionValuesV1,
} from "@/modules/nutrition-source/source-selection-v1";
import { UNITS, unitBasis } from "@/modules/calorie-diary/units";

const values = (caloriesKcal: number | null, proteinG: number | null = 0): NutritionValuesV1 => ({
  caloriesKcal, proteinG, fatG: null, carbsG: null,
});

describe("nutrition source selection v1", () => {
  it.each(["phone", "diary"] as const)("prefers the only positive source over %s priority", (priority) => {
    expect(selectNutritionSourceV1({ phone: values(2200), diary: values(0), priority }).source).toBe("phone");
    expect(selectNutritionSourceV1({ phone: values(0), diary: values(1800), priority }).source).toBe("diary");
    expect(selectNutritionSourceV1({ phone: values(null), diary: values(1800), priority }).source).toBe("diary");
  });
  it.each(["phone", "diary"] as const)("uses %s priority when both sources have calories", (priority) => {
    expect(selectNutritionSourceV1({ phone: values(2200), diary: values(1800), priority }).source).toBe(priority);
  });
  it("preserves unknowns and true zero macros without mixing sources", () => {
    expect(selectNutritionSourceV1({ phone: values(2200, 100), diary: values(1800, 0), priority: "diary" }).values)
      .toEqual(values(1800, 0));
  });
  it("preserves legacy phone zero and absence when neither source has calories", () => {
    expect(selectNutritionSourceV1({ phone: values(0), diary: values(0), priority: "diary" }).values.caloriesKcal).toBe(0);
    expect(selectNutritionSourceV1({ phone: values(null), diary: null, priority: "phone" }).values.caloriesKcal).toBeNull();
  });
});

describe("diary nutrition aggregation v1", () => {
  const row = (over: Partial<DiaryNutritionRowV1> = {}): DiaryNutritionRowV1 => ({
    date: "2026-12-14", amount: 100, basisAmount: 100,
    caloriesKcalPer100: 100, proteinGPer100: 10, fatGPer100: 5, carbsGPer100: 20, ...over,
  });
  const day = (rows: DiaryNutritionRowV1[]) => aggregateDiaryNutritionV1(rows).get("2026-12-14");

  it("scales grams and millilitres by amount over 100", () => {
    expect(day([row({ amount: 250, caloriesKcalPer100: 80 })])).toMatchObject({ caloriesKcal: 200 });
    expect(day([row({ amount: 50, proteinGPer100: 12 })])).toMatchObject({ proteinG: 6 });
  });

  it("scales a piece or a serving by its count, not by count over 100", () => {
    // Values are stored per ONE piece or serving; the diary page shows 3 x 80 kcal = 240 kcal and the model must agree.
    expect(day([row({ amount: 3, basisAmount: 1, caloriesKcalPer100: 80, proteinGPer100: 5, fatGPer100: 2, carbsGPer100: 10 })]))
      .toEqual({ caloriesKcal: 240, proteinG: 15, fatG: 6, carbsG: 30 });
    expect(day([row({ amount: 0.5, basisAmount: 1, caloriesKcalPer100: 300 })])).toMatchObject({ caloriesKcal: 150 });
  });

  it("matches the diary basis of every unit", () => {
    for (const unit of UNITS) {
      const basis = unitBasis(unit);
      expect(day([row({ amount: 2 * basis, basisAmount: basis, caloriesKcalPer100: 50 })])).toMatchObject({ caloriesKcal: 100 });
    }
  });

  it("adds grams, pieces and a quick intake logged on the same day", () => {
    expect(day([
      row({ amount: 200, caloriesKcalPer100: 50 }), // 100 kcal
      row({ amount: 2, basisAmount: 1, caloriesKcalPer100: 90 }), // 180 kcal
      row({ amount: 100, caloriesKcalPer100: 400 }), // quick intake: 400 kcal
    ])).toMatchObject({ caloriesKcal: 680 });
  });

  it("keeps a nutrient unknown when any item of the day lacks it", () => {
    expect(day([row({ amount: 2, basisAmount: 1 }), row({ amount: 1, basisAmount: 1, proteinGPer100: null })]))
      .toMatchObject({ caloriesKcal: 300, proteinG: null });
  });

  it("treats an unusable basis as unknown instead of dividing by it", () => {
    expect(day([row({ basisAmount: 0 })])).toEqual({ caloriesKcal: null, proteinG: null, fatG: null, carbsG: null });
    expect(day([row({ basisAmount: -1 })])?.caloriesKcal).toBeNull();
    expect(day([row({ basisAmount: Number.NaN })])?.caloriesKcal).toBeNull();
  });

  it("reads a row without a basis as the stored default of 100", () => {
    const legacy: DiaryNutritionRowV1 = {
      date: "2026-12-14", amount: 150, caloriesKcalPer100: 60, proteinGPer100: 10, fatGPer100: 5, carbsGPer100: 20,
    };
    expect(day([legacy])).toMatchObject({ caloriesKcal: 90 });
  });

  it("selects the basis wherever diary rows are read", () => {
    expect(DIARY_NUTRITION_ROW_SELECT).toEqual({
      date: true, amount: true, basisAmount: true,
      caloriesKcalPer100: true, proteinGPer100: true, fatGPer100: true, carbsGPer100: true,
    });
  });
});
