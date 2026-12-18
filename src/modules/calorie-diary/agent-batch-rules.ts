import { createHash } from "node:crypto";
import { z } from "zod";
import { isValidGtin } from "../food-catalog/product-barcode";
import { DiaryDateSchema } from "./calorie-diary.schema";

export const AGENT_MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type AgentMealSlot = typeof AGENT_MEAL_SLOTS[number];

export function validateNewProductName(name: string, packaged = false): { ok: true; name: string } | { ok: false; reason: "combined_items" | "size_word" | "too_long" | "empty" } {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (trimmed.length > (packaged ? 200 : 60) || /[\p{Cc}\p{Cf}]/u.test(trimmed)) return { ok: false, reason: "too_long" };
  if (packaged) return { ok: true, name: trimmed };
  if (!/^[\p{L}\p{M} ]+$/u.test(trimmed)) return { ok: false, reason: "combined_items" };
  if (/(?<![\p{L}\p{N}])(?:великий|велика|велике|великого|великої|середній|середня|середнє|середнього|маленький|маленька|маленьке|маленького|малий|мала|мале|малого|супервеликий|супервеликого|розмір)(?![\p{L}\p{N}])/iu.test(trimmed)) return { ok: false, reason: "size_word" };
  return { ok: true, name: trimmed };
}
export function isKcalConsistent(input: { caloriesPer100: number; proteinPer100: number; fatPer100: number; carbsPer100: number }): boolean {
  return Math.abs(input.caloriesPer100 - (4 * input.proteinPer100 + 4 * input.carbsPer100 + 9 * input.fatPer100)) <= 0.15 * Math.max(input.caloriesPer100, 1);
}
export function derivedOperationKey(batchKey: string, index: number): string {
  const hash = createHash("sha256").update(`${batchKey}#${index}`, "utf8").digest("hex").slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}
export const AgentAmountSchema = z.object({ unit: z.enum(["g", "ml", "pc", "sv"]), value: z.number().finite().positive().max(100000), portion: z.string().trim().min(1).max(60).optional() }).superRefine((amount, context) => {
  if (amount.portion && (amount.unit === "g" || amount.unit === "ml")) context.addIssue({ code: "custom", path: ["portion"], message: "Only count units can select a portion" });
  if ((amount.unit === "pc" || amount.unit === "sv") && amount.value > 1000) context.addIssue({ code: "custom", path: ["value"], message: "At most 1000 pieces" });
});
const mealSlot = z.enum(AGENT_MEAL_SLOTS);
const nutrient = z.number().finite().min(0).max(100);
const portionSchema = z.object({ label: z.string().trim().min(1).max(60).refine(v => !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v)), amount: z.number().finite().positive().max(10000) });
const productSchema = z.object({
  name: z.string(), barcode: z.string().refine(isValidGtin, "Invalid GTIN checksum or length").optional(), brand: z.string().trim().min(1).max(120).refine(v => !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v), "Invalid brand characters").optional(), labelSource: z.literal("package").optional(),
  unit: z.enum(["g", "ml"]).optional(), caloriesPer100: z.number().finite().min(0).max(900),
  proteinPer100: nutrient, fatPer100: nutrient, carbsPer100: nutrient, fibrePer100: nutrient, portions: z.array(portionSchema).max(10).optional(),
}).strict().refine(p => !p.barcode || p.labelSource === "package", "Barcode requires a package label.").refine(p => !p.brand || p.labelSource === "package", "A brand requires a package label.");
const date = DiaryDateSchema.optional();
const catalogEntrySchema = z.object({ productId: z.string().min(1).max(64), displayName: z.string().trim().min(1).max(200).optional(), mealSlot, date, amount: AgentAmountSchema }).strict();
const newProductEntrySchema = z.object({ product: productSchema, mealSlot, date, amount: AgentAmountSchema }).strict();
const freeNutrient = z.number().finite().min(0).max(100000);
const freeFormEntrySchema = z.object({ name: z.string(), mealSlot, date, quickReason: z.literal("unidentified_dish").optional(), caloriesKcal: freeNutrient, proteinG: freeNutrient, fatG: freeNutrient, carbsG: freeNutrient, fibreG: freeNutrient }).strict();
const entrySchema = z.union([catalogEntrySchema, newProductEntrySchema, freeFormEntrySchema]);
export const AgentBatchBodySchema = z.object({ date, entries: z.array(entrySchema).min(1).max(30) })
  .refine(b => Boolean(b.date) || b.entries.every(e => Boolean(e.date)), "Every entry needs a date when no default date is given.");
export type AgentAmount = z.infer<typeof AgentAmountSchema>;
export type AgentPortion = z.infer<typeof portionSchema>;
export type AgentNewProduct = z.infer<typeof productSchema>;
export type AgentCatalogEntry = z.infer<typeof catalogEntrySchema>;
export type AgentNewProductEntry = z.infer<typeof newProductEntrySchema>;
export type AgentFreeFormEntry = z.infer<typeof freeFormEntrySchema>;
export type AgentBatchEntry = z.infer<typeof entrySchema>;
export type AgentBatchBody = z.infer<typeof AgentBatchBodySchema>;