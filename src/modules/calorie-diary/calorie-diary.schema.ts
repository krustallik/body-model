import { z } from "zod";
import { INTAKE_MARK_LEVELS } from "@/modules/nutrition-source/intake-mark";
import { inclusiveCalendarDayCount } from "@/modules/days/calendar-range";
import { AGENT_DIARY_MAX_DAYS } from "./calorie-diary.range";
import { MEAL_SLOTS, type MealSlot } from "./meal-slots";
import { UNITS, unitBasis, type Unit } from "./units";

export const DiaryDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Expected a valid calendar date");

export const MealSlotSchema = z.enum(MEAL_SLOTS);

const nullableNutrient = z.number().finite().min(0).max(100_000).nullable();
const requiredNutrient = z.number().finite().min(0).max(100_000);
// Fibre is never required of a person: left out is "unknown", and 0 is a measured zero. Only the agent must state it.
const optionalFibre = z.number().finite().min(0).max(100_000).nullable().optional();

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
  unit: z.enum(UNITS),
  basisAmount: z.union([z.literal(100), z.literal(1)]),
  catalogProductId: z.string().trim().min(1).max(240).nullable().optional(),
  mealSlot: MealSlotSchema.default("snack"),
  caloriesKcal: nullableNutrient,
  proteinG: nullableNutrient,
  fatG: nullableNutrient,
  carbsG: nullableNutrient,
  fibreG: optionalFibre,
  portion: DiaryPortionSchema.optional(),
}).strict().superRefine((entry, context) => {
  if (entry.basisAmount !== unitBasis(entry.unit)) context.addIssue({ code: "custom", path: ["basisAmount"], message: "Basis does not match the unit" });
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
  fibreG: optionalFibre,
}).strict();

// What an AI agent sends: the same one-off intake as a quick entry, optionally for another day or meal.
export const AgentQuickEntrySchema = z.object({
  quickReason: z.literal("unidentified_dish").optional(),
  name: z.string().trim().min(1).max(200),
  date: DiaryDateSchema.optional(),
  mealSlot: MealSlotSchema.default("snack"),
  caloriesKcal: requiredNutrient,
  proteinG: requiredNutrient,
  fatG: requiredNutrient,
  carbsG: requiredNutrient,
  // Optional in the schema only so the endpoint can answer a call without it with an instruction instead of a 400.
  // The route requires it: see agent-fibre-instruction.ts.
  fibreG: requiredNutrient.nullable().optional(),
}).strict();

// An agent's edit of any entry of its owner. Nutrition values are for the whole entry (what a read returns), so the server
// converts them to the entry's own per-100 snapshot. Fibre is accounted for here whatever the owner's switch says.
export const AgentEntryPatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  date: DiaryDateSchema.optional(),
  mealSlot: MealSlotSchema.optional(),
  amount: z.number().finite().positive().max(1_000_000).optional(),
  caloriesKcal: requiredNutrient.optional(),
  proteinG: requiredNutrient.optional(),
  fatG: requiredNutrient.optional(),
  carbsG: requiredNutrient.optional(),
  fibreG: requiredNutrient.optional(),
}).strict().refine(
  (value) => Object.values(value).some((item) => item !== undefined),
  "Nothing to update",
);

export const DiaryListQuerySchema = z.object({ date: DiaryDateSchema }).strict();
export const IntakeMarkInputSchema = z.object({ date: DiaryDateSchema, level: z.enum(INTAKE_MARK_LEVELS) }).strict();
// catalogProductId switches a plain grams or millilitres entry to another catalog source of the same unit.
// A quick entry (a one-off intake) is edited by its name and nutrition only: its amount is always one whole intake.
export const DiaryPatchSchema = z.object({
  amount: z.number().finite().positive().max(1_000_000).optional(),
  portionCount: z.number().finite().positive().max(1000).optional(),
  // Switches the entry to a catalog portion of its own food (sortOrder from the entry's portions) for this many portions,
  // or with null back to grams or millilitres, keeping its total amount unless amount is sent with it.
  portion: z.object({ sortOrder: z.number().int().min(0).max(1000), count: z.number().finite().positive().max(1000) }).strict().nullable().optional(),
  mealSlot: MealSlotSchema.optional(),
  catalogProductId: z.string().trim().min(1).max(240).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  caloriesKcal: requiredNutrient.optional(),
  proteinG: requiredNutrient.optional(),
  fatG: requiredNutrient.optional(),
  carbsG: requiredNutrient.optional(),
  fibreG: optionalFibre,
}).strict().refine(
  (value) => Object.values(value).some((item) => item !== undefined),
  "Nothing to update",
);

export const DiaryActivityQuerySchema = z.object({
  today: DiaryDateSchema,
  from: DiaryDateSchema,
  to: DiaryDateSchema,
}).strict().refine((value) => value.from <= value.to, "from must not be after to");

// The agent reads its diary for a period it chooses: both days inclusive, at most 366 days, no other parameters.
export const AgentDiaryRangeQuerySchema = z.object({
  from: DiaryDateSchema,
  to: DiaryDateSchema,
}).strict().superRefine((value, context) => {
  if (value.from > value.to) {
    context.addIssue({ code: "custom", path: ["to"], message: "to must not be before from" });
  } else if ((inclusiveCalendarDayCount(value.from, value.to) ?? 0) > AGENT_DIARY_MAX_DAYS) {
    context.addIssue({ code: "custom", path: ["to"], message: `the range is longer than ${AGENT_DIARY_MAX_DAYS} days` });
  }
});

export type DiaryCreateInput = z.infer<typeof DiaryCreateSchema>;
export type DiaryQuickCreateInput = z.infer<typeof DiaryQuickCreateSchema>;
export type DiaryPatchInput = z.infer<typeof DiaryPatchSchema>;
export type AgentEntryPatchInput = z.infer<typeof AgentEntryPatchSchema>;
export type DiaryActivityQuery = z.infer<typeof DiaryActivityQuerySchema>;
export type AgentDiaryRangeQuery = z.infer<typeof AgentDiaryRangeQuerySchema>;
export type DiaryEntryDto = {
  id: number;
  date: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  amount: number;
  unit: Unit;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  // Fibre of the entry's amount. null is unknown, never zero; 0 is a stated zero.
  fibreG: number | null;
  // True when the entry was written without fibre accounting, so its unknown fibre is "not accounted", not "no data".
  fibreUntracked: boolean;
  // Nutrition per 100 units as snapshotted, so the editor can preview any amount before saving.
  per100: { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null; fibreG: number | null };
  mealSlot: MealSlot;
  // Quick entries have no portion: their nutrition is the whole intake, so the UI shows no amount for them.
  quick: boolean;
  // Set only for a portion entry: the portion's label and how many of it were logged.
  portionLabel: string | null;
  portionCount: number | null;
  // True when an AI agent wrote the entry through the agent endpoint.
  aiAssisted: boolean;
};
export type DiaryTotals = Pick<DiaryEntryDto, "caloriesKcal" | "proteinG" | "fatG" | "carbsG" | "fibreG">;
