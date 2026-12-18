import { describe, expect, it } from "vitest";
import { AgentProductPatchSchema, agentProductChange, productAuditDiff, productVersion } from "@/modules/food-catalog/agent-product-rules";
import type { FoodCatalogProduct } from "@/modules/food-catalog/food-catalog.types";

const product: FoodCatalogProduct = {
  id: "egg", name: "Яйце", brand: null, barcode: null, unit: "g",
  caloriesKcal: 140, proteinG: 12, fatG: 10, carbsG: 0.5, fibreG: 0,
  portions: [{ sortOrder: 0, label: "Мале", amount: 40 }],
};
describe("agent catalog corrections", () => {
  it("rejects deletion, unknown fields, negative values and invisible characters", () => {
    const expectedVersion = productVersion(product);
    for (const patch of [{ delete: true }, { portions: [] }, { portions: [{ sortOrder: 0, delete: true }] }, { fibreG: -1 }, { portions: [{ label: "large\u202e", amount: 60 }] }]) {
      expect(AgentProductPatchSchema.safeParse({ expectedVersion, ...patch }).success).toBe(false);
    }
  });
  it("adds and adjusts portions without removing any or changing the input", () => {
    const result = agentProductChange(product, { expectedVersion: productVersion(product), portions: [{ sortOrder: 0, amount: 60 }, { label: "Велике", amount: 60 }] });
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.error);
    expect(result.product.portions).toEqual([{ sortOrder: 0, label: "Мале", amount: 60 }, { sortOrder: 1, label: "Велике", amount: 60 }]);
    expect(product.portions?.[0]?.amount).toBe(40);
    expect(agentProductChange(product, { expectedVersion: productVersion(product), portions: [{ sortOrder: 0, amount: 42 }] })).toEqual({ ok: false, error: "correction_too_small" });
    expect(productAuditDiff(product, result.product).changed).toHaveProperty("portions");
    expect(productVersion(result.product)).not.toBe(productVersion(product));
  });
  it("validates nutrient bounds using the product unit", () => {
    const patch = { expectedVersion: productVersion(product), caloriesKcal: 1000 };
    expect(agentProductChange(product, patch)).toEqual({ ok: false, error: "nutrient_out_of_range" });
    const serving = { ...product, unit: "sv" as const, caloriesKcal: 1000, proteinG: 100, fatG: 40, carbsG: 60 };
    expect(agentProductChange(serving, { expectedVersion: productVersion(serving), portions: [{ label: "Порція", amount: 1 }] }).ok).toBe(true);
  });
  it("preserves zero, accepts a missing nutrient and rejects small or inconsistent changes", () => {
    expect(agentProductChange(product, { expectedVersion: productVersion(product), fibreG: 0.5 })).toEqual({ ok: false, error: "correction_too_small" });
    expect(agentProductChange({ ...product, fibreG: null }, { expectedVersion: productVersion(product), fibreG: 0 }).ok).toBe(true);
    expect(agentProductChange(product, { expectedVersion: productVersion(product), caloriesKcal: 300 })).toEqual({ ok: false, error: "consistency" });
    expect(agentProductChange(product, { expectedVersion: productVersion(product), portions: [{ sortOrder: 8, amount: 10 }] })).toEqual({ ok: false, error: "portion_not_found" });
  });
});