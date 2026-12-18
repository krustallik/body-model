import { createHash } from "node:crypto";
import { z } from "zod";
import type { FoodCatalogProduct } from "./food-catalog.types";

const nutrient = z.number().finite().min(0).max(100000);
export const AgentProductPatchSchema = z.object({
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  caloriesKcal: z.number().finite().min(0).max(100000).optional(),
  proteinG: nutrient.optional(), fatG: nutrient.optional(), carbsG: nutrient.optional(), fibreG: nutrient.optional(),
  portions: z.array(z.union([
    z.object({ sortOrder: z.number().int().min(0), amount: z.number().finite().positive().max(10000) }).strict(),
    z.object({ label: z.string().trim().min(1).max(60).refine(v => !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v)), amount: z.number().finite().positive().max(10000) }).strict(),
  ])).min(1).max(10).optional(),
}).strict().refine(p => Object.keys(p).length > 1, "Provide at least one change.");
export type AgentProductPatch = z.infer<typeof AgentProductPatchSchema>;
export const NUTRIENT_KEYS = ["caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"] as const;

const NUTRIENT_REVIEW_DIFFERENCE = { caloriesKcal: 200, grams: 20 } as const;
const PORTION_REVIEW_DIFFERENCE = 100;

// Large changes to known shared values need a person to review the product.
function needsReview(before: number, after: number, minimumDifference: number): boolean {
  return Math.abs(before - after) > minimumDifference
    && Math.max(before, after) > 3 * Math.max(Math.min(before, after), 1);
}

export function productVersion(product: FoodCatalogProduct): string {
  return createHash("sha256").update(JSON.stringify([
    product.id, product.name, product.brand, product.barcode, product.unit, product.fibreUntracked ?? false, ...NUTRIENT_KEYS.map(k => product[k] ?? null),
    (product.portions ?? []).map(p => [p.sortOrder, p.label, p.amount]),
  ])).digest("hex");
}

export function productAuditDiff(before: FoodCatalogProduct, after: FoodCatalogProduct) {
  const previous: Record<string, unknown> = {}, changed: Record<string, unknown> = {};
  for (const key of NUTRIENT_KEYS) {
    if ((before[key] ?? null) !== (after[key] ?? null)) {
      previous[key] = before[key] ?? null;
      changed[key] = after[key] ?? null;
    }
  }
  if ((before.fibreUntracked ?? false) !== (after.fibreUntracked ?? false)) { previous.fibreUntracked = before.fibreUntracked ?? false; changed.fibreUntracked = after.fibreUntracked ?? false; }
  if (JSON.stringify(before.portions ?? []) !== JSON.stringify(after.portions ?? [])) {
    previous.portions = before.portions ?? [];
    changed.portions = after.portions ?? [];
  }
  return { previous, changed };
}

export type AgentCorrectionReference = { nutrients: Partial<Record<typeof NUTRIENT_KEYS[number], number>>; portions: Map<number, number> };

export function agentProductChange(before: FoodCatalogProduct, patch: AgentProductPatch, reference?: AgentCorrectionReference):
  { ok: true; product: FoodCatalogProduct } | { ok: false; error: string } {
  if ((before.unit === "g" || before.unit === "ml") && NUTRIENT_KEYS.some(key => patch[key] !== undefined && patch[key]! > (key === "caloriesKcal" ? 900 : 100))) return { ok: false, error: "nutrient_out_of_range" };
  const product = { ...before, portions: (before.portions ?? []).map(p => ({ ...p })) };
  if (patch.fibreG !== undefined) product.fibreUntracked = false;
  for (const key of NUTRIENT_KEYS) {
    const value = patch[key];
    if (value === undefined || value === before[key]) continue;
    const old = before[key];
    const baseline = reference?.nutrients[key];
    const reviewDifference = key === "caloriesKcal" ? NUTRIENT_REVIEW_DIFFERENCE.caloriesKcal : NUTRIENT_REVIEW_DIFFERENCE.grams;
    if ((old != null && needsReview(old, value, reviewDifference))
      || (baseline !== undefined && needsReview(baseline, value, reviewDifference))) {
      return { ok: false, error: "correction_requires_review" };
    }
    // Preserve known values unless the correction is materially different.
    const material = old == null || (key === "caloriesKcal" ? Math.abs(value - old) > Math.max(old, 1) * 0.1 : Math.abs(value - old) > 1);
    if (!material) return { ok: false, error: "correction_too_small" };
    product[key] = value;
  }
  if (["caloriesKcal", "proteinG", "fatG", "carbsG"].some(k => k in patch)) {
    const { caloriesKcal: c, proteinG: p, fatG: f, carbsG: a } = product;
    if (c === null || p === null || f === null || a === null || Math.abs(c - (4*p + 9*f + 4*a)) > 0.15 * Math.max(c, 1)) {
      return { ok: false, error: "consistency" };
    }
  }
  for (const portion of patch.portions ?? []) {
    if ("sortOrder" in portion) {
      const existing = product.portions.find(p => p.sortOrder === portion.sortOrder);
      if (!existing) return { ok: false, error: "portion_not_found" };
      if (existing.amount === portion.amount) continue;
      if (Math.abs(existing.amount - portion.amount) <= existing.amount * 0.25) return { ok: false, error: "correction_too_small" };
      const baseline = reference?.portions.get(portion.sortOrder);
      if (needsReview(existing.amount, portion.amount, PORTION_REVIEW_DIFFERENCE) || (baseline !== undefined && needsReview(baseline, portion.amount, PORTION_REVIEW_DIFFERENCE))) return { ok: false, error: "correction_requires_review" };
      existing.amount = portion.amount;
    } else {
      if (product.portions.some(p => p.label.trim().toLocaleLowerCase() === portion.label.toLocaleLowerCase())) return { ok: false, error: "duplicate_portion" };
      product.portions.push({ sortOrder: Math.max(-1, ...product.portions.map(p => p.sortOrder)) + 1, label: portion.label, amount: portion.amount });
    }
  }
  if (Object.keys(productAuditDiff(before, product).changed).length === 0) return { ok: false, error: "no_changes" };
  return { ok: true, product };
}
