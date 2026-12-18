import { describe, expect, it } from "vitest";
import { AgentBatchBodySchema, validateNewProductName } from "@/modules/calorie-diary/agent-batch-rules";
describe("multi-day and package input", () => {
  const entry = { productId: "egg", mealSlot: "breakfast", amount: { unit: "g", value: 100 } };
  it("requires a date for every entry unless a default is supplied", () => {
    expect(AgentBatchBodySchema.safeParse({ entries: [{ ...entry, date: "2026-12-18" }, { ...entry, date: "2026-12-19" }] }).success).toBe(true);
    expect(AgentBatchBodySchema.safeParse({ entries: [{ ...entry, date: "2026-12-18" }, entry] }).success).toBe(false);
    expect(AgentBatchBodySchema.safeParse({ date: "2026-12-18", entries: [entry, { ...entry, date: "2026-12-19" }] }).success).toBe(true);
  });
  it("accepts exact package labels with brands and rejects hidden control characters", () => {
    const product = { name: "Penne No. 5", brand: "Brand 2", labelSource: "package", caloriesPer100: 100, proteinPer100: 5, fatPer100: 4, carbsPer100: 11, fibrePer100: 0 };
    const wrap = (p: unknown) => ({ date: "2026-12-18", entries: [{ product: p, mealSlot: "lunch", amount: { unit: "g", value: 100 } }] });
    expect(AgentBatchBodySchema.safeParse(wrap(product)).success).toBe(true);
    expect(AgentBatchBodySchema.safeParse(wrap({ ...product, brand: "Brand\u202e2" })).success).toBe(false);
    expect(AgentBatchBodySchema.safeParse(wrap({ ...product, labelSource: undefined })).success).toBe(false);
    expect(validateNewProductName(product.name, true).ok).toBe(true);
    expect(validateNewProductName(product.name).ok).toBe(false);
  });
});