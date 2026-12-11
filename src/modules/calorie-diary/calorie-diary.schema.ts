import { z } from "zod";
import { MEAL_SLOTS, type MealSlot } from "./meal-slots";

export const DiaryDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Expected a valid calendar date");

export const MealSlotSchema = z.enum(MEAL_SLOTS);

const nullableNutrient = z.number().finite().min(0).max(100_000).nullable();
const requiredNutrient = z.number().finite().min(0).max(100_000);

// A portion is a named catalog portion (its position) times a count. The server takes the amount from the
// catalog, so a portion entry never sends its own amount.
export const DiaryPortionSchema = z.object({
  position: z.number().int().min(0).max(99),
  count: z.number().finite().positive().max(1000),
}).strict();

export const DiaryCreateSchema = z.object({
  date: DiaryDateSchema,
  name: z.string().trim().min(1).max(200),
  brand: z.string().trim().max(120).nullable(),
  barcode: z.string().trim().max(32).nullable(),
  amount: z.number().finite().positive().max(1_000_000).optional(),
  unit: z.enum(["g", "ml"]),
  basisAmount: z.literal(100),
  catalogProductId: z.string().trim().min(1).max(240).nullable().optional(),
  mealSlot: MealSlotSchema.default("snack"),
  caloriesKcal: nullableNutrient,
  proteinG: nullableNutrient,
  fatG: nullableNutrient,
  carbsG: nullableNutrient,
  portion: DiaryPortionSchema.optional(),
}).strict().superRefine((entry, context) => {
  if (entry.portion) {
    if (entry.amount !== undefined) context.addIssue({ code: "custom", path: ["amount"], message: "A portion entry takes its amount from the portion" });
    if (!entry.catalogProductId) context.addIssue({ code: "custom", path: ["catalogProductId"], message: "A portion needs a catalog product" });
  } else if (entry.amount === undefined) {
    context.addIssue({ code: "custom", path: ["amount"], message: "Amount is required without a portion" });
  }
});

// One-off intake: a free name and its nutrition. It is never saved as a catalog product or a dish.
export const DiaryQuickCreateSchema = z.object({
  date: DiaryDateSchema,
  name: z.string().trim().min(1).max(200),
  mealSlot: MealSlotSchema,
  caloriesKcal: requiredNutrient,
  proteinG: requiredNutrient,
  fatG: requiredNutrient,
  carbsG: requiredNutrient,
}).strict();

export const DiaryListQuerySchema = z.object({ date: DiaryDateSchema }).strict();
export const DiaryPatchSchema = z.object({
  amount: z.number().finite().positive().max(1_000_000).optional(),
  portionCount: z.number().finite().positive().max(1000).optional(),
  mealSlot: MealSlotSchema.optional(),
}).strict().refine(
  (value) => value.amount !== undefined || value.portionCount !== undefined || value.mealSlot !== undefined,
  "Nothing to update",
);

export type DiaryCreateInput = z.infer<typeof DiaryCreateSchema>;
export type DiaryQuickCreateInput = z.infer<typeof DiaryQuickCreateSchema>;
export type DiaryPatchInput = z.infer<typeof DiaryPatchSchema>;
export type DiaryEntryDto = {
  id: number;
  date: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  amount: number;
  unit: "g" | "ml";
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  mealSlot: MealSlot;
  // Quick entries have no portion: their nutrition is the whole intake, so the UI shows no amount for them.
  quick: boolean;
  // Set only for a portion entry: the portion's label and how many of it were logged.
  portionLabel: string | null;
  portionCount: number | null;
};
export type DiaryTotals = Pick<DiaryEntryDto, "caloriesKcal" | "proteinG" | "fatG" | "carbsG">;
