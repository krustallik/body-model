import { z } from "zod";
import { UNITS } from "../calorie-diary/units";

export const CreateFoodProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  brand: z.string().trim().max(120).nullable(),
  barcode: z.string().trim().regex(/^(?!0+$)\d{6,14}$/).nullable(),
  unit: z.enum(UNITS),
  caloriesKcal: z.number().finite().min(0).max(100_000).nullable(),
  proteinG: z.number().finite().min(0).max(100_000).nullable(),
  fatG: z.number().finite().min(0).max(100_000).nullable(),
  carbsG: z.number().finite().min(0).max(100_000).nullable(),
  // Optional. Left out means "not given" and is stored as unknown; 0 is a real zero.
  fibreG: z.number().finite().min(0).max(100_000).nullable().optional(),
}).strict();

// A correction changes what the product is called and what it contains; its unit, barcode and source stay.
export const CorrectFoodProductSchema = z.object({
  name: z.string().trim().min(1).max(200).refine(v => !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v)),
  brand: z.string().trim().max(120).refine(v => !/[\u0000-\u001f\u007f\p{Cf}]/u.test(v)).nullable(),
  caloriesKcal: z.number().finite().min(0).max(100_000),
  proteinG: z.number().finite().min(0).max(100_000),
  fatG: z.number().finite().min(0).max(100_000),
  carbsG: z.number().finite().min(0).max(100_000),
  // Optional. Left out keeps the product's fibre as it is.
  fibreG: z.number().finite().min(0).max(100_000).nullable().optional(),
}).strict();
