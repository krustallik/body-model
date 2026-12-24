import { z } from "zod";
import { RESISTANCE, SESSION_INTENT, TRAINING_LIMITS, type ResistanceType } from "./training.constants";
import { CalendarDateSchema, parseNullableNumericInput } from "@/modules/days/day.schema";
import { loadConfigV1Schema, setExecutionOverrideReadSchema, setExecutionOverrideV1Schema } from "./load-accounting-v1";
import { isValidTimeZone } from "@/model/time-zone";

/** Write-only guard: historical overrides keep using the permissive read schema. */
export const setExecutionOverrideWriteV1Schema = setExecutionOverrideV1Schema.superRefine((override, ctx) => {
  for (const field of ["additionalLoadKg", "assistanceLoadKg"] as const) {
    const value = override[field];
    if (value !== undefined && value > TRAINING_LIMITS.maxLoadKg) {
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: `${field} must not exceed ${TRAINING_LIMITS.maxLoadKg} kg`,
      });
    }
  }
});

export const setExecutionOverrideWriteSchema = setExecutionOverrideReadSchema.superRefine((override, ctx) => {
  const maximum = TRAINING_LIMITS.maxLoadKg;
  if ((override.additionalLoadKg ?? 0) > maximum
      || (override.assistanceLoadKg ?? 0) > maximum
      || ("assistanceLoadKgSigned" in override && Math.abs(override.assistanceLoadKgSigned ?? 0) > maximum)) {
    ctx.addIssue({ code: "custom", path: ["assistanceLoadKgSigned"], message: `set load must not exceed ${maximum} kg` });
  }
});

export function setOverrideMatchesResistanceCategory(
  override: z.infer<typeof setExecutionOverrideReadSchema>,
  resistanceType: ResistanceType,
): boolean {
  if (resistanceType === RESISTANCE.BODYWEIGHT
      && "assistanceLoadKgSigned" in override
      && override.assistanceLoadKgSigned !== undefined) return false;
  if (resistanceType === RESISTANCE.BODYWEIGHT && override.assistanceLoadKg !== undefined) return false;
  if (resistanceType === RESISTANCE.ASSISTANCE && override.additionalLoadKg !== undefined) return false;

  const isBodyweight = resistanceType === RESISTANCE.BODYWEIGHT || resistanceType === RESISTANCE.ASSISTANCE;
  const hasBodyweightLoads = override.additionalLoadKg !== undefined
    || override.assistanceLoadKg !== undefined
    || ("assistanceLoadKgSigned" in override && override.assistanceLoadKgSigned !== undefined);
  if (!isBodyweight && hasBodyweightLoads) return false;
  if (resistanceType === RESISTANCE.RESISTANCE_BAND
      && override.loadInput !== undefined && override.loadInput !== "nominal-kg-per-logged-side") return false;
  if (resistanceType !== RESISTANCE.RESISTANCE_BAND && override.loadInput === "nominal-kg-per-logged-side") return false;
  return true;
}

export const ResistanceTypeSchema = z.enum([
  RESISTANCE.EXTERNAL_WEIGHT,
  RESISTANCE.RESISTANCE_BAND,
  RESISTANCE.BODYWEIGHT,
  RESISTANCE.ASSISTANCE,
]);

export const SessionIntentSchema = z.enum([
  SESSION_INTENT.REGULAR,
  SESSION_INTENT.EASY_DELOAD,
  SESSION_INTENT.STRENGTH,
  SESSION_INTENT.TEST,
  SESSION_INTENT.RETURN_FROM_BREAK,
]);

export const UpdateCatalogLoadAccountingConfigSchema = z.object({
  loadAccountingConfig: loadConfigV1Schema.nullable(),
}).strict();

export const CatalogExerciseIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
}).strict();

const positiveInt = z.number().int().positive();

export const ProgramExerciseInputSchema = z.object({
  catalogId: positiveInt,
  plannedSets: z.number().int().positive().max(TRAINING_LIMITS.maxPlannedSets),
  /** Accepted for old clients but ignored; the catalog owns the category. */
  resistanceType: ResistanceTypeSchema.optional(),
  plannedRepsMin: z.number().int().positive().max(TRAINING_LIMITS.maxReps).nullable().optional(),
  plannedRepsMax: z.number().int().positive().max(TRAINING_LIMITS.maxReps).nullable().optional(),
  plannedRir: z.number().int().min(TRAINING_LIMITS.minRir).max(TRAINING_LIMITS.maxRir).nullable().optional(),
  order: z.number().int().nonnegative().optional(),
}).strict().refine(
  (exercise) => exercise.plannedRepsMin == null || exercise.plannedRepsMax == null || exercise.plannedRepsMin <= exercise.plannedRepsMax,
  { message: "plannedRepsMin must not exceed plannedRepsMax", path: ["plannedRepsMax"] },
);

export const CreateProgramSchema = z.object({
  name: z.string().trim().min(1).max(TRAINING_LIMITS.maxProgramNameLength),
  exercises: z.array(ProgramExerciseInputSchema).min(1).max(TRAINING_LIMITS.maxExercisesPerProgram),
}).strict();

export const UpdateProgramSchema = z.object({
  name: z.string().trim().min(1).max(TRAINING_LIMITS.maxProgramNameLength).optional(),
  exercises: z.array(ProgramExerciseInputSchema).min(1).max(TRAINING_LIMITS.maxExercisesPerProgram).optional(),
  /** The version the editor was opened with. A newer one in the database refuses the save with 409. */
  baseVersionId: positiveInt.optional(),
}).strict().refine(
  (value) => value.name !== undefined || value.exercises !== undefined,
  "at least one of name or exercises is required",
);

export const ProgramIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
}).strict();

export const SessionIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
}).strict();

export const SessionExerciseParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  exerciseId: z.coerce.number().int().positive(),
}).strict();

export const SessionSetParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  setId: z.coerce.number().int().positive(),
}).strict();

export const StartSessionSchema = z.object({
  programId: positiveInt,
  /** Optional for old clients; omitted values use legacy-default provenance. */
  timeZone: z.string().optional().refine((value) => value === undefined || isValidTimeZone(value)),
  sessionIntent: SessionIntentSchema.nullable().optional(),
  trainingBlockLabel: z.string().trim().max(80).nullable().optional(),
  trainingWeekNumber: z.number().int().min(1).max(52).nullable().optional(),
}).strict();

export const StartDynamicSessionSchema = z.object({
  /** Optional for older clients; omitted values use legacy-default provenance. */
  timeZone: z.string().optional().refine((value) => value === undefined || isValidTimeZone(value)),
  sessionIntent: SessionIntentSchema.nullable().optional(),
  trainingBlockLabel: z.string().trim().max(80).nullable().optional(),
  trainingWeekNumber: z.number().int().min(1).max(52).nullable().optional(),
}).strict();

export const UpdateSessionAccountingContextSchema = z.object({
  effectiveAccountingAt: z.string().datetime({ offset: true }).optional(),
  timeZone: z.string().min(1).max(80).optional().refine((value) => value === undefined || isValidTimeZone(value)),
}).strict().refine((value) => value.effectiveAccountingAt !== undefined || value.timeZone !== undefined, {
  message: "provide effectiveAccountingAt or timeZone",
});

export const UpdateSessionLoadAssessmentSchema = z.object({
  status: z.enum(["lighter", "not-lighter"]),
}).strict();

const nullableLoad = z.preprocess(
  parseNullableNumericInput,
  z.number().nonnegative().max(TRAINING_LIMITS.maxLoadKg).nullable().optional(),
);

/** ENGINEERING RIR domain 0–10 — not a scientific exclusion threshold. */
const nullableRir = z.preprocess(
  parseNullableNumericInput,
  z.number().int().min(TRAINING_LIMITS.minRir).max(TRAINING_LIMITS.maxRir).nullable().optional(),
);

export const CreateSetSchema = z.object({
  reps: z.preprocess(parseNullableNumericInput, z.number().int().positive().max(TRAINING_LIMITS.maxReps)),
  weightKg: nullableLoad,
  bandNominalResistanceKg: nullableLoad,
  rir: nullableRir,
  restBeforeSeconds: z.preprocess(
    parseNullableNumericInput,
    z.number().int().min(0).max(TRAINING_LIMITS.maxRestBeforeSeconds).nullable().optional(),
  ),
  setNumber: z.preprocess(parseNullableNumericInput, z.number().int().positive().optional()),
  completedAt: z.string().datetime({ offset: true }).optional(),
  comment: z.string().trim().max(TRAINING_LIMITS.maxSetCommentLength).nullable().optional(),
  loadAccountingOverride: setExecutionOverrideWriteSchema.nullable().optional(),
}).strict();

/** Date/program selection remains a browser draft until this first set is saved. */
export const CreateManualRetrospectiveSchema = z.object({
  programId: positiveInt.nullable(),
  trainingLocalDate: CalendarDateSchema,
  catalogExerciseId: positiveInt,
  firstSet: CreateSetSchema.omit({ completedAt: true }),
}).strict();

export const UpdateSetSchema = z.object({
  reps: z.preprocess(parseNullableNumericInput, z.number().int().positive().max(TRAINING_LIMITS.maxReps).optional()),
  weightKg: nullableLoad,
  bandNominalResistanceKg: nullableLoad,
  rir: nullableRir,
  restBeforeSeconds: z.preprocess(
    parseNullableNumericInput,
    z.number().int().min(0).max(TRAINING_LIMITS.maxRestBeforeSeconds).nullable().optional(),
  ),
  completedAt: z.string().datetime({ offset: true }).nullable().optional(),
  comment: z.string().trim().max(TRAINING_LIMITS.maxSetCommentLength).nullable().optional(),
  loadAccountingOverride: setExecutionOverrideWriteSchema.nullable().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  "at least one set field is required",
);

export const ManualMatchSchema = z.union([
  z.object({
    /** Resume Garmin matching after explicitly marking a LIVE session no-sync. */
    action: z.literal("resume-pending"),
  }).strict(),
  z.object({
    /** Workout id to link, or null to explicitly finalize as UNMATCHED. */
    workoutId: z.number().int().positive().nullable(),
  }).strict(),
]);

export const CreateFromWorkoutSchema = z.object({
  workoutId: positiveInt,
  programId: positiveInt,
  programVersionId: positiveInt.optional(),
}).strict();

export const BulkCreateFromWorkoutsSchema = z.object({
  workoutIds: z.array(positiveInt).min(1).max(50),
  programId: positiveInt,
  programVersionId: positiveInt.optional(),
}).strict();

export const ChangeSessionProgramSchema = z.object({
  programId: positiveInt,
  programVersionId: positiveInt.optional(),
}).strict();

export const CreateSessionExerciseSchema = z.object({
  catalogId: positiveInt,
  plannedSets: z.number().int().nonnegative().max(TRAINING_LIMITS.maxPlannedSets).default(3),
  /** Accepted for old clients but ignored; the catalog owns the category. */
  resistanceType: ResistanceTypeSchema.optional(),
  order: z.number().int().nonnegative().optional(),
}).strict();

export const UpdateSessionExerciseSchema = z.object({
  plannedSets: z.number().int().nonnegative().max(TRAINING_LIMITS.maxPlannedSets).optional(),
  /** Accepted for old clients but ignored; the persisted category is immutable here. */
  resistanceType: ResistanceTypeSchema.optional(),
  /** Legacy compatibility input; confirmation never clears recorded set loads. */
  confirmResistanceChange: z.boolean().optional(),
  order: z.number().int().nonnegative().optional(),
}).strict().refine(
  (value) =>
    value.plannedSets !== undefined
    || value.resistanceType !== undefined
    || value.confirmResistanceChange !== undefined
    || value.order !== undefined,
  "at least one exercise field is required",
);

export const DeleteSessionExerciseSchema = z.object({
  confirm: z.boolean().optional(),
}).strict();

export const ReorderSessionExercisesSchema = z.object({
  exerciseIds: z.array(positiveInt).min(1).max(TRAINING_LIMITS.maxExercisesPerProgram),
}).strict();

export const HistoricalWorkoutsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).optional(),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  onlyMissingDiary: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
}).strict();

export const RecentSessionsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).optional(),
}).strict();

export const CatalogListQuerySchema = z.object({
  includeInactive: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
}).strict();

export const ProgramListQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
}).strict();

export type CreateProgramInput = z.infer<typeof CreateProgramSchema>;
export type UpdateProgramInput = z.infer<typeof UpdateProgramSchema>;
export type StartSessionInput = z.infer<typeof StartSessionSchema>;
export type CreateManualRetrospectiveInput = z.infer<typeof CreateManualRetrospectiveSchema>;
export type CreateSetInput = z.infer<typeof CreateSetSchema>;
export type UpdateSetInput = z.infer<typeof UpdateSetSchema>;
export type ManualMatchInput = z.infer<typeof ManualMatchSchema>;
export type CreateFromWorkoutInput = z.infer<typeof CreateFromWorkoutSchema>;
export type BulkCreateFromWorkoutsInput = z.infer<typeof BulkCreateFromWorkoutsSchema>;
export type ChangeSessionProgramInput = z.infer<typeof ChangeSessionProgramSchema>;
export type CreateSessionExerciseInput = z.infer<typeof CreateSessionExerciseSchema>;
export type UpdateSessionExerciseInput = z.infer<typeof UpdateSessionExerciseSchema>;
export type DeleteSessionExerciseInput = z.infer<typeof DeleteSessionExerciseSchema>;
export type ReorderSessionExercisesInput = z.infer<typeof ReorderSessionExercisesSchema>;
export type UpdateCatalogLoadAccountingConfigInput = z.infer<typeof UpdateCatalogLoadAccountingConfigSchema>;
export type HistoricalWorkoutsQuery = z.infer<typeof HistoricalWorkoutsQuerySchema>;
