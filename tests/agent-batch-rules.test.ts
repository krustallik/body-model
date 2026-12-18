import { describe, expect, it } from "vitest";
import { AgentBatchBodySchema, derivedOperationKey, isKcalConsistent, validateNewProductName } from "@/modules/calorie-diary/agent-batch-rules";

describe("agent batch rules", () => {
  it("validates ordinary names and exact package labels separately", () => {
    for (const name of ["Малина", "Куряче філе варене", "Сир мякий", "Banana"]) expect(validateNewProductName(name)).toEqual({ ok: true, name });
    for (const [name, reason] of [["Kiwi + banana", "combined_items"], ["Курка x3", "combined_items"], ["Яйце/перепілчине", "combined_items"], ["Сир м'який", "combined_items"], ["Банан великий", "size_word"], ["", "empty"], ["a".repeat(61), "too_long"], ["a\nb", "too_long"]]) expect(validateNewProductName(name)).toEqual({ ok: false, reason });
    expect(validateNewProductName("Penne No. 5", true)).toEqual({ ok: true, name: "Penne No. 5" });
    expect(validateNewProductName("Bad\u0000label", true).ok).toBe(false);
  });
  it("checks calorie consistency including the boundary", () => {
    expect(isKcalConsistent({ caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0 })).toBe(true);
    expect(isKcalConsistent({ caloriesPer100: 100, proteinPer100: 25, fatPer100: 0, carbsPer100: 3.75 })).toBe(true);
    expect(isKcalConsistent({ caloriesPer100: 100, proteinPer100: 25, fatPer100: 0, carbsPer100: 3.76 })).toBe(false);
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
    const product = { product: { name: "Огірок", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 1, portions: [{ label: "piece", amount: 100 }] }, mealSlot: "snack", amount: { unit: "pc", value: 1 } };
    const free = { name: "meal", mealSlot: "dinner", caloriesKcal: 100, proteinG: 1, fatG: 2, carbsG: 3, fibreG: 4 };
    const body = { date: "2026-01-05", entries: [catalog, product, free] };
    expect(AgentBatchBodySchema.safeParse(body).success).toBe(true);
    expect(AgentBatchBodySchema.safeParse({ ...body, entries: [{ ...product, product: { ...product.product, unit: "ml" }, amount: { unit: "ml", value: 1 } }] }).success).toBe(true);
    expect(validateNewProductName("Kiwi + banana").ok).toBe(false);
    for (const invalid of [
      { ...body, date: "2026-1-5" }, { ...body, entries: [] }, { ...body, entries: Array(31).fill(catalog) },
      { ...body, entries: [{ ...catalog, extra: true }] }, { ...body, entries: [{ ...product, product: { ...product.product, extra: true } }] },

      { ...body, entries: [{ ...free, proteinG: Infinity }] }, { ...body, entries: [{ ...catalog, amount: { unit: "g", value: -1 } }] },
    ]) expect(AgentBatchBodySchema.safeParse(invalid).success).toBe(false);
  });
});

it("requires a complete checksum-valid package barcode as a string", () => {
  const product = { name: "Penne 5", brand: "Marca", labelSource: "package", caloriesPer100: 100,
    proteinPer100: 5, fatPer100: 0, carbsPer100: 20, fibrePer100: 1 };
  const parse = (barcode: unknown, labelSource: unknown = "package") => AgentBatchBodySchema.safeParse({
    date: "2026-12-18", entries: [{ product: { ...product, barcode, labelSource }, mealSlot: "lunch", amount: { unit: "g", value: 100 } }]
  }).success;
  expect(parse("4006381333931")).toBe(true);
  expect(parse("04006381333931")).toBe(true);
  expect(parse("4006381333932")).toBe(false);
  expect(parse("40063813339")).toBe(false);
  expect(parse(4006381333931)).toBe(false);
  expect(parse("4006381333931", undefined)).toBe(true);
  expect(parse("4006381333931", null)).toBe(false);
});
