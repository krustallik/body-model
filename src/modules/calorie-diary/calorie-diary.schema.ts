import { z } from "zod";

export const DiaryDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Expected a valid calendar date");

const nullableNutrient = z.number().finite().min(0).max(100_000).nullable();
export const DiaryCreateSchema = z.object({
  date: DiaryDateSchema,
  name: z.string().trim().min(1).max(200),
  brand: z.string().trim().max(120).nullable(),
  barcode: z.string().trim().max(32).nullable(),
  amount: z.number().finite().positive().max(1_000_000),
  unit: z.enum(["g", "ml"]),
  basisAmount: z.literal(100),
  catalogProductId: z.string().trim().min(1).max(240).nullable().optional(),
  caloriesKcal: nullableNutrient,
  proteinG: nullableNutrient,
  fatG: nullableNutrient,
  carbsG: nullableNutrient,
}).strict();

export const DiaryListQuerySchema = z.object({ date: DiaryDateSchema }).strict();
export const DiaryPatchSchema = z.object({ amount: z.number().finite().positive().max(1_000_000) }).strict();

export type DiaryCreateInput = z.infer<typeof DiaryCreateSchema>;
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
};
export type DiaryTotals = Pick<DiaryEntryDto, "caloriesKcal" | "proteinG" | "fatG" | "carbsG">;
