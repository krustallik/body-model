import { createHash } from "node:crypto";
import { z } from "zod";
import { DiaryDateSchema } from "./calorie-diary.schema";

export const AGENT_MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type AgentMealSlot = (typeof AGENT_MEAL_SLOTS)[number];

export function validateNewProductName(name: string): { ok: true; name: string } | { ok: false; reason: "combined_items" | "size_word" | "too_long" | "empty" } {
  const trimmed = name.trim();
  if (/[+/]|(?<![\p{L}\p{N}])[x×]\s*\d/iu.test(trimmed)) return { ok: false, reason: "combined_items" };
  if (/(?<![\p{L}\p{N}])(?:великий|велика|велике|великого|великої|середній|середня|середнє|середнього|маленький|маленька|маленьке|маленького|малий|мала|мале|малого|супервеликий|супервеликого|розмір)(?![\p{L}\p{N}])/iu.test(trimmed)) return { ok: false, reason: "size_word" };
  if (!trimmed) return { ok: false, reason: "empty" };
  if (trimmed.length > 60 || /[\r\n]/.test(name)) return { ok: false, reason: "too_long" };
  return { ok: true, name: trimmed };
}

export function isKcalConsistent(input: { caloriesPer100: number; proteinPer100: number; fatPer100: number; carbsPer100: number }): boolean {
  return Math.abs(input.caloriesPer100 - (4 * input.proteinPer100 + 4 * input.carbsPer100 + 9 * input.fatPer100)) <= 0.15 * Math.max(input.caloriesPer100, 1);
}

export function derivedOperationKey(batchKey: string, index: number): string {
  const hash = createHash("sha256").update(`${batchKey}#${index}`, "utf8").digest("hex").slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}

// A piece count is a portion count, which the diary accepts up to 1000; grams are an amount up to 100 kg.
export const AgentAmountSchema = z.object({ unit: z.enum(["g", "ml", "pc"]), value: z.number().finite().positive().max(100000), portion: z.string().trim().min(1).max(60).optional() })
  .superRefine((amount, context) => {
    if (amount.unit === "pc" && amount.value > 1000) context.addIssue({ code: "custom", path: ["value"], message: "At most 1000 pieces" });
  });
const mealSlot = z.enum(AGENT_MEAL_SLOTS);
const nutrient = z.number().finite().min(0).max(100);
const portionSchema = z.object({ label: z.string().trim().min(1).max(60), amount: z.number().finite().positive().max(10000) });
const productSchema = z.object({ name: z.string(), unit: z.enum(["g", "ml"]).optional(), caloriesPer100: z.number().finite().min(0).max(900), proteinPer100: nutrient, fatPer100: nutrient, carbsPer100: nutrient, fibrePer100: nutrient, portions: z.array(portionSchema).max(10).optional() }).strict();
const catalogEntrySchema = z.object({ productId: z.string().min(1).max(64), mealSlot, amount: AgentAmountSchema }).strict();
const newProductEntrySchema = z.object({ product: productSchema, mealSlot, amount: AgentAmountSchema }).strict();
const freeNutrient = z.number().finite().min(0).max(100000);
const freeFormEntrySchema = z.object({ name: z.string(), mealSlot, caloriesKcal: freeNutrient, proteinG: freeNutrient, fatG: freeNutrient, carbsG: freeNutrient, fibreG: freeNutrient }).strict();
const entrySchema = z.union([catalogEntrySchema, newProductEntrySchema, freeFormEntrySchema]);
export const AgentBatchBodySchema = z.object({ date: DiaryDateSchema, entries: z.array(entrySchema).min(1).max(30) });
export type AgentAmount = z.infer<typeof AgentAmountSchema>;
export type AgentPortion = z.infer<typeof portionSchema>;
export type AgentNewProduct = z.infer<typeof productSchema>;
export type AgentCatalogEntry = z.infer<typeof catalogEntrySchema>;
export type AgentNewProductEntry = z.infer<typeof newProductEntrySchema>;
export type AgentFreeFormEntry = z.infer<typeof freeFormEntrySchema>;
export type AgentBatchEntry = z.infer<typeof entrySchema>;
export type AgentBatchBody = z.infer<typeof AgentBatchBodySchema>;
