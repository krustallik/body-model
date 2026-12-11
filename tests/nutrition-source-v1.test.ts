import { describe, expect, it } from "vitest";
import { selectNutritionSourceV1, type NutritionValuesV1 } from "@/modules/nutrition-source/source-selection-v1";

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
