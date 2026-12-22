import { z } from "zod";
import { CalendarDateSchema, parseNullableNumericInput } from "@/modules/days/day.schema";
import { type HealthSyncPreferences, type HealthSyncPreferenceKey } from "./profile.preferences";

const todayDate = () => new Date().toISOString().slice(0, 10);

export const SexSchema = z.enum(["male", "female"]);
export const LocaleSchema = z.enum(["uk", "en"]);

export const HealthSyncPreferencesSchema = z.object({
  healthSyncEnabled: z.boolean(),
  weightTracking: z.boolean(),
  bodyFatTracking: z.boolean(),
  stepsTracking: z.boolean(),
  nutritionTracking: z.boolean(),
  trainingTracking: z.boolean(),
  workTracking: z.boolean(),
  watchForStrengthTraining: z.boolean(),
  stepperSync: z.boolean(),
  heartRate: z.boolean(),
  restingHeartRate: z.boolean(),
  sleepDuration: z.boolean(),
  sleepPhases: z.boolean(),
  walkingDistance: z.boolean(),
  walkingSpeedSync: z.boolean(),
}).strict();

export const HealthSyncPreferencesPatchSchema = z.object({
  healthSyncPreferences: HealthSyncPreferencesSchema.partial(),
}).strict();

export type { HealthSyncPreferences, HealthSyncPreferenceKey };
export type HealthSyncPreferencesPatch = z.infer<typeof HealthSyncPreferencesPatchSchema>["healthSyncPreferences"];

const requiredNumeric = (schema: z.ZodNumber) =>
  z.preprocess(parseNullableNumericInput, schema);

const optionalNumeric = (schema: z.ZodNumber) =>
  z.preprocess(parseNullableNumericInput, schema.nullable().optional());

const optionalDate = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  CalendarDateSchema.nullable().optional(),
);

export const ProfileInputSchema = z.object({
  locale: LocaleSchema.default("uk"),
  sex: SexSchema,
  dateOfBirth: CalendarDateSchema.refine(
    (value) => value <= todayDate(),
    "dateOfBirth must not be in the future",
  ),
  heightCm: requiredNumeric(z.number().positive().max(300)),
  /** Typical step length in cm; used to estimate walking distance from steps. Empty clears it. */
  stepLengthCm: optionalNumeric(z.number().min(20).max(200)),
  targetWeightKg: optionalNumeric(z.number().positive().max(500)),
  targetDate: optionalDate,
  autoAdvanceExercises: z.boolean().optional(),
}).strict();

export type ProfileInput = z.infer<typeof ProfileInputSchema>;
