import { z } from "zod";

export const CreateFoodProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  brand: z.string().trim().max(120).nullable(),
  barcode: z.string().trim().max(32).nullable(),
  unit: z.enum(["g", "ml"]),
  caloriesKcal: z.number().finite().min(0).max(100_000).nullable(),
  proteinG: z.number().finite().min(0).max(100_000).nullable(),
  fatG: z.number().finite().min(0).max(100_000).nullable(),
  carbsG: z.number().finite().min(0).max(100_000).nullable(),
}).strict();
