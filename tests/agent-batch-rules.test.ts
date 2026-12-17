import { describe, expect, it } from "vitest";
import { AgentBatchBodySchema, derivedOperationKey, isKcalConsistent, validateNewProductName } from "@/modules/calorie-diary/agent-batch-rules";

describe("agent batch rules", () => {
  it("validates specific product names", () => {
    expect(validateNewProductName("Малина")).toEqual({ ok: true, name: "Малина" });
    for (const word of ["великий", "великого", "середній", "середнього", "малий", "малого", "розмір", "S", "M", "L", "XL"]) {
      expect(validateNewProductName(`Банан ${word}`)).toEqual({ ok: false, reason: "name_not_specific" });
    }
    for (const name of ["Огірок", "Куряче філе, варене", "Яловичина, сира"]) expect(validateNewProductName(name)).toEqual({ ok: true, name });
    expect(validateNewProductName("  Огірок  ")).toEqual({ ok: true, name: "Огірок" });
    for (const name of ["", "   ", "one two three four five six", "a".repeat(61), "a\nb"]) expect(validateNewProductName(name)).toEqual({ ok: false, reason: "name_not_specific" });
  });
  it("checks calorie consistency including the boundary", () => {
    expect(isKcalConsistent({ caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.6 })).toBe(true);
    expect(isKcalConsistent({ caloriesPer100: 100, proteinPer100: 25, fatPer100: 0, carbsPer100: 6.25 })).toBe(true);
    expect(isKcalConsistent({ caloriesPer100: 100, proteinPer100: 25, fatPer100: 0, carbsPer100: 6.26 })).toBe(false);
    expect(isKcalConsistent({ caloriesPer100: 0, proteinPer100: 0, fatPer100: 0, carbsPer100: 0 })).toBe(true);
  });
  it("derives stable distinct 36-character keys", () => {
    const key = derivedOperationKey("batch", 0);
    expect(key).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(key).toHaveLength(36);
    expect(derivedOperationKey("batch", 0)).toBe(key);
    expect(derivedOperationKey("batch", 1)).not.toBe(key);
    expect(derivedOperationKey("other", 0)).not.toBe(key);
  });
  it("validates batch entry shapes and limits", () => {
    const catalog = { productId: "id", mealSlot: "lunch", amount: { unit: "g", value: 100 } };
    const product = { product: { name: "Огірок", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.6, fibrePer100: 1, portions: [{ label: "piece", amount: 100 }] }, mealSlot: "snack", amount: { unit: "pc", value: 1 } };
    const free = { name: "meal", mealSlot: "dinner", caloriesKcal: 100, proteinG: 1, fatG: 2, carbsG: 3, fibreG: 4 };
    const body = { date: "2026-01-05", entries: [catalog, product, free] };
    expect(AgentBatchBodySchema.safeParse(body).success).toBe(true);
    for (const invalid of [
      { ...body, date: "2026-1-5" }, { ...body, entries: [] }, { ...body, entries: Array(31).fill(catalog) },
      { ...body, entries: [{ ...catalog, extra: true }] }, { ...body, entries: [{ ...product, product: { ...product.product, extra: true } }] },
      { ...body, entries: [{ ...catalog, amount: { unit: "ml", value: 1 } }] },
      { ...body, entries: [{ ...free, proteinG: Infinity }] }, { ...body, entries: [{ ...catalog, amount: { unit: "g", value: -1 } }] },
    ]) expect(AgentBatchBodySchema.safeParse(invalid).success).toBe(false);
  });
});
