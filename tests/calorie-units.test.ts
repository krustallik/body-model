import { describe, expect, it } from "vitest";
import { DiaryCreateSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { isUnit, scaleNutrients, unitBasis, unitLabel } from "@/modules/calorie-diary/units";

const entry = {
  date: "2026-12-12", name: "Яблуко", brand: null, barcode: null, amount: 2, unit: "pc", basisAmount: 1,
  catalogProductId: null, mealSlot: "snack", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14,
};

describe("calorie units", () => {
  it("stores grams and millilitres per 100, and pieces and servings per 1", () => {
    expect(unitBasis("g")).toBe(100);
    expect(unitBasis("ml")).toBe(100);
    expect(unitBasis("pc")).toBe(1);
    expect(unitBasis("sv")).toBe(1);
  });

  it("knows only the four measures", () => {
    expect(isUnit("pc")).toBe(true);
    expect(isUnit("cup")).toBe(false);
  });

  it("labels the measures for both languages", () => {
    expect(unitLabel("pc", true)).toBe("шт");
    expect(unitLabel("sv", true)).toBe("порц.");
    expect(unitLabel("pc", false)).toBe("pc");
  });

  it("scales per-piece values by the count and per-100 values by the grams", () => {
    expect(scaleNutrients({ caloriesKcal: 52, proteinG: 0.3, fatG: null, carbsG: 14 }, 2, 1)).toEqual({ caloriesKcal: 104, proteinG: 0.6, fatG: null, carbsG: 28 });
    expect(scaleNutrients({ caloriesKcal: 60, proteinG: 1, fatG: 0.5, carbsG: 15 }, 250, 100)).toEqual({ caloriesKcal: 150, proteinG: 2.5, fatG: 1.25, carbsG: 37.5 });
  });

  it("accepts a piece entry with basis 1 and rejects a mismatched basis", () => {
    expect(DiaryCreateSchema.safeParse(entry).success).toBe(true);
    expect(DiaryCreateSchema.safeParse({ ...entry, basisAmount: 100 }).success).toBe(false);
    expect(DiaryCreateSchema.safeParse({ ...entry, unit: "g", basisAmount: 1 }).success).toBe(false);
    expect(DiaryCreateSchema.safeParse({ ...entry, unit: "cup" }).success).toBe(false);
  });
});
