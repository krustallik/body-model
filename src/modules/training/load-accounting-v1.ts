import { z } from "zod";
import type { CanonicalExerciseStableKey } from "./canonical-exercise-identity";
import { CANONICAL_EXERCISE_IDENTITIES } from "./canonical-exercise-identity";

export const LOAD_ACCOUNTING_METHOD_V1 = "bodycast-load-accounting-v1" as const;
export const LEGACY_LOAD_INTERPRETATION_V1 = "bodycast-historical-load-entry-v1" as const;
export const BODYWEIGHT_COUNT_ONLY_CONFIG_VERSION_V1 = "bodycast-bodyweight-count-only-v1" as const;
/** Legacy automatic 70% snapshot version; retained only to safely read old raw snapshots. */
export const CANONICAL_PUSH_UP_CONFIG_VERSION_V1 = "bodycast-push-up-load-approx-v1" as const;

const baseShape = {
  schemaVersion: z.literal(1),
  configVersion: z.string().trim().min(1).max(80),
  inventoryCount: z.union([z.literal(1), z.literal(2)]),
  loadedSides: z.union([z.literal(1), z.literal(2)]),
  execution: z.enum(["simultaneous", "alternating", "unilateral"]),
  equipment: z.object({
    equipmentId: z.string().trim().min(1).max(80),
    setupId: z.string().trim().min(1).max(80),
  }).strict(),
};

const perSideExternalSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("external-per-implement-per-side"),
  resistanceType: z.literal("external"),
  loadInput: z.literal("per-implement-kg"),
  repsMeaning: z.literal("per-side"),
}).strict().superRefine((config, context) => {
  if (config.execution === "simultaneous"
      && config.loadedSides > config.inventoryCount) {
    context.addIssue({
      code: "custom",
      path: ["inventoryCount"],
      message: "simultaneous per-side loading requires one implement per loaded side",
    });
  }
});

const perSideExternalPairSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("external-per-implement-pair-per-side"),
  resistanceType: z.literal("external"),
  loadInput: z.literal("per-implement-kg"),
  repsMeaning: z.literal("per-side"),
}).strict().superRefine((config, context) => {
  if (config.inventoryCount !== 2 || config.loadedSides !== 2) {
    context.addIssue({ code: "custom", path: ["inventoryCount"], message: "paired per-side loading requires two implements and two loaded sides" });
  }
  if (config.execution === "simultaneous") {
    context.addIssue({ code: "custom", path: ["execution"], message: "paired per-side loading is reserved for alternating/unilateral side-by-side execution" });
  }
});

const perMovementPerImplementSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("external-per-implement-per-movement"),
  resistanceType: z.literal("external"),
  loadInput: z.literal("per-implement-kg"),
  repsMeaning: z.literal("per-movement"),
  implementsPerMovement: z.union([z.literal(1), z.literal(2)]),
}).strict().superRefine((config, context) => {
  if (config.implementsPerMovement > config.inventoryCount) {
    context.addIssue({
      code: "custom",
      path: ["implementsPerMovement"],
      message: "implementsPerMovement cannot exceed inventoryCount",
    });
  }
  if (config.execution !== "simultaneous" && config.implementsPerMovement !== 1) {
    context.addIssue({
      code: "custom",
      path: ["implementsPerMovement"],
      message: "alternating and unilateral movements load one implement at a time",
    });
  }
});

const completeSetupSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("external-complete-setup-per-movement"),
  resistanceType: z.literal("external"),
  loadInput: z.literal("complete-setup-kg"),
  repsMeaning: z.literal("per-movement"),
}).strict();

const bandLoggedSideSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("band-nominal-per-logged-side"),
  resistanceType: z.literal("band-nominal"),
  loadInput: z.literal("nominal-kg-per-logged-side"),
  repsMeaning: z.literal("per-logged-side"),
}).strict();

const bandPerSideSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("band-nominal-per-side"),
  resistanceType: z.literal("band-nominal"),
  loadInput: z.literal("nominal-kg-per-logged-side"),
  repsMeaning: z.literal("per-side"),
}).strict();

const bodyweightMovementSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("bodyweight-reference-per-movement"),
  resistanceType: z.literal("bodyweight"),
  loadInput: z.literal("bodyweight-reference"),
  repsMeaning: z.literal("per-movement"),
  bodyweightFraction: z.number().finite().gt(0).max(1).optional(),
}).strict();

const bodyweightPerSideSchema = z.object({
  ...baseShape,
  accountingKind: z.literal("bodyweight-reference-per-side"),
  resistanceType: z.literal("bodyweight"),
  loadInput: z.literal("bodyweight-reference"),
  repsMeaning: z.literal("per-side"),
  bodyweightFraction: z.number().finite().gt(0).max(1).optional(),
}).strict();

export const loadConfigV1Schema = z.discriminatedUnion("accountingKind", [
  perSideExternalSchema,
  perSideExternalPairSchema,
  perMovementPerImplementSchema,
  completeSetupSchema,
  bandLoggedSideSchema,
  bandPerSideSchema,
  bodyweightMovementSchema,
  bodyweightPerSideSchema,
]);

export type LoadConfigV1 = z.infer<typeof loadConfigV1Schema>;
export type ResistanceTypeV1 = LoadConfigV1["resistanceType"];

const asymmetricRepsSchema = z.object({
  kind: z.literal("asymmetric-per-side"),
  left: z.number().int().nonnegative(),
  right: z.number().int().nonnegative(),
}).strict().refine((value) => value.left + value.right > 0, {
  message: "at least one side must have a positive repetition count",
});

export const setExecutionOverrideV1Schema = z.object({
  inventoryCount: z.union([z.literal(1), z.literal(2)]).optional(),
  loadedSides: z.union([z.literal(1), z.literal(2)]).optional(),
  execution: z.enum(["simultaneous", "alternating", "unilateral"]).optional(),
  loadInput: z.enum([
    "per-implement-kg",
    "complete-setup-kg",
    "nominal-kg-per-logged-side",
  ]).optional(),
  repsMeaning: z.enum(["per-side", "per-movement", "per-logged-side"]).optional(),
  implementsPerMovement: z.union([z.literal(1), z.literal(2)]).optional(),
  reps: asymmetricRepsSchema.optional(),
  additionalLoadKg: z.number().finite().nonnegative().optional(),
  assistanceLoadKg: z.number().finite().nonnegative().optional(),
  equipmentSetupId: z.string().trim().min(1).max(80).optional(),
}).strict().superRefine((override, context) => {
  if (override.additionalLoadKg !== undefined
      && override.assistanceLoadKg !== undefined
      && override.additionalLoadKg > 0
      && override.assistanceLoadKg > 0) {
    context.addIssue({
      code: "custom",
      path: ["assistanceLoadKg"],
      message: "a set cannot be both additionally loaded and assisted",
    });
  }
});

export type SetExecutionOverrideV1 = z.infer<typeof setExecutionOverrideV1Schema>;

/** New signed assistance meaning; V1 positive-magnitude snapshots stay readable as-is. */
export const setExecutionOverrideV2Schema = z.object({
  schemaVersion: z.literal(2),
  inventoryCount: z.union([z.literal(1), z.literal(2)]).optional(),
  loadedSides: z.union([z.literal(1), z.literal(2)]).optional(),
  execution: z.enum(["simultaneous", "alternating", "unilateral"]).optional(),
  loadInput: z.enum(["per-implement-kg", "complete-setup-kg", "nominal-kg-per-logged-side"]).optional(),
  repsMeaning: z.enum(["per-side", "per-movement", "per-logged-side"]).optional(),
  implementsPerMovement: z.union([z.literal(1), z.literal(2)]).optional(),
  reps: asymmetricRepsSchema.optional(),
  additionalLoadKg: z.number().finite().nonnegative().optional(),
  assistanceLoadKg: z.never().optional(),
  assistanceLoadKgSigned: z.number().finite().max(0).optional(),
  equipmentSetupId: z.string().trim().min(1).max(80).optional(),
}).strict().superRefine((override, context) => {
  if ((override.additionalLoadKg ?? 0) > 0 && (override.assistanceLoadKgSigned ?? 0) < 0) {
    context.addIssue({ code: "custom", path: ["assistanceLoadKgSigned"], message: "a set cannot be both additionally loaded and assisted" });
  }
});

export const setExecutionOverrideReadSchema = z.union([
  setExecutionOverrideV1Schema,
  setExecutionOverrideV2Schema,
]);

export type SetExecutionOverrideV2 = z.infer<typeof setExecutionOverrideV2Schema>;
export type SetExecutionOverride = SetExecutionOverrideV1 | SetExecutionOverrideV2;

export function signedAssistanceForUi(value: unknown): number | undefined {
  const parsed = setExecutionOverrideReadSchema.safeParse(value);
  if (!parsed.success) return undefined;
  if ("schemaVersion" in parsed.data) return parsed.data.assistanceLoadKgSigned;
  return parsed.data.assistanceLoadKg === undefined ? undefined : -Math.abs(parsed.data.assistanceLoadKg);
}

/** Normalize only for calculation; callers keep the persisted V1/V2 JSON untouched. */
export function normalizeSetExecutionOverride(value: unknown): SetExecutionOverrideV1 | null {
  if (value == null) return null;
  const parsed = setExecutionOverrideReadSchema.safeParse(value);
  if (!parsed.success) return null;
  if ("schemaVersion" in parsed.data) {
    const assistanceLoadKgSigned = parsed.data.assistanceLoadKgSigned;
    const common = Object.fromEntries(Object.entries(parsed.data).filter(([key]) =>
      key !== "schemaVersion" && key !== "assistanceLoadKgSigned" && key !== "assistanceLoadKg"));
    return {
      ...common,
      assistanceLoadKg: assistanceLoadKgSigned === undefined ? undefined : Math.abs(assistanceLoadKgSigned),
    } as SetExecutionOverrideV1;
  }
  return parsed.data;
}

export type IdentityStatusV1 =
  | "canonical-snapshot"
  | "known-legacy"
  | "custom"
  | "ambiguous"
  | "unverified";

export type IdentityEvidenceV1 = {
  status: IdentityStatusV1;
  stableKey: string | null;
};

export type IdentityInventoryEvidenceV1 = {
  sourceExerciseCatalogId: number | null;
  snapshotStableKey: string | null;
  catalogStableKey: string | null;
};

export type IdentityInventoryClassV1 = "canonical" | "legacy" | "custom" | "ambiguous";

const canonicalKeys = new Set<string>(
  CANONICAL_EXERCISE_IDENTITIES.map(({ stableKey }) => stableKey),
);

/** Classifies persisted identity only; display names are deliberately absent. */
export function classifyPersistedExerciseIdentityV1(
  evidence: IdentityInventoryEvidenceV1,
): IdentityInventoryClassV1 {
  const snapshotKey = evidence.snapshotStableKey?.trim() || null;
  const catalogKey = evidence.catalogStableKey?.trim() || null;
  if (snapshotKey && catalogKey && snapshotKey !== catalogKey) return "ambiguous";
  if (snapshotKey) {
    if (canonicalKeys.has(snapshotKey)) return "canonical";
    return "custom";
  }
  if (catalogKey && canonicalKeys.has(catalogKey)) return "legacy";
  if (evidence.sourceExerciseCatalogId !== null) return "custom";
  return "ambiguous";
}

export function summarizePersistedExerciseIdentityV1(
  evidence: readonly IdentityInventoryEvidenceV1[],
): Record<IdentityInventoryClassV1, number> {
  const result: Record<IdentityInventoryClassV1, number> = {
    canonical: 0,
    legacy: 0,
    custom: 0,
    ambiguous: 0,
  };
  for (const row of evidence) result[classifyPersistedExerciseIdentityV1(row)] += 1;
  return result;
}

const legacyConfigVersion = LEGACY_LOAD_INTERPRETATION_V1;

function common(
  inventoryCount: 1 | 2,
  loadedSides: 1 | 2,
  execution: LoadConfigV1["execution"],
  equipmentId: string,
  setupId: string,
) {
  return {
    schemaVersion: 1 as const,
    configVersion: legacyConfigVersion,
    inventoryCount,
    loadedSides,
    execution,
    equipment: { equipmentId, setupId },
  };
}

function legacyPerSide(equipmentId = "dumbbell", setupId = "single-dumbbell"): LoadConfigV1 {
  return {
    ...common(1, 2, "unilateral", equipmentId, setupId),
    accountingKind: "external-per-implement-per-side",
    resistanceType: "external",
    loadInput: "per-implement-kg",
    repsMeaning: "per-side",
  };
}

function legacyDumbbellPairPerSide(setupId: string): LoadConfigV1 {
  return {
    ...common(2, 2, "unilateral", "dumbbell", setupId),
    accountingKind: "external-per-implement-pair-per-side",
    resistanceType: "external",
    loadInput: "per-implement-kg",
    repsMeaning: "per-side",
  };
}

function legacyDumbbellPair(execution: "simultaneous" | "alternating" = "simultaneous"): LoadConfigV1 {
  return {
    ...common(2, 2, execution, "dumbbell", "pair"),
    accountingKind: "external-per-implement-per-side",
    resistanceType: "external",
    loadInput: "per-implement-kg",
    repsMeaning: "per-side",
  };
}

function legacySingleDumbbellPerMovement(setupId: string): LoadConfigV1 {
  return {
    ...common(1, 1, "simultaneous", "dumbbell", setupId),
    accountingKind: "external-per-implement-per-movement",
    resistanceType: "external",
    loadInput: "per-implement-kg",
    repsMeaning: "per-movement",
    implementsPerMovement: 1,
  };
}

function legacyBand(setupId: string, equipmentId = "resistance-band"): LoadConfigV1 {
  return {
    ...common(1, 2, "unilateral", equipmentId, setupId),
    accountingKind: "band-nominal-per-logged-side",
    resistanceType: "band-nominal",
    loadInput: "nominal-kg-per-logged-side",
    repsMeaning: "per-logged-side",
  };
}

function legacyBodyweight(
  equipmentId: string,
  setupId: string,
  bodyweightFraction?: number,
  configVersion: string = LEGACY_LOAD_INTERPRETATION_V1,
): LoadConfigV1 {
  return {
    ...common(1, 2, "simultaneous", equipmentId, setupId),
    ...(configVersion === LEGACY_LOAD_INTERPRETATION_V1 ? {} : { configVersion }),
    accountingKind: "bodyweight-reference-per-movement",
    resistanceType: "bodyweight",
    loadInput: "bodyweight-reference",
    repsMeaning: "per-movement",
    ...(bodyweightFraction === undefined ? {} : { bodyweightFraction }),
  };
}

function immutableConfig<T extends LoadConfigV1>(config: T): Readonly<T> {
  Object.freeze(config.equipment);
  return Object.freeze(config);
}

/** Frozen identity-to-config map for canonical exercises. */
export const LEGACY_LOAD_CONFIGS_V1: Readonly<Partial<Record<
  CanonicalExerciseStableKey,
  Readonly<LoadConfigV1>
>>> = Object.freeze({
  incline_dumbbell_press_30deg: immutableConfig(legacyDumbbellPair()),
  flat_dumbbell_fly: immutableConfig(legacyDumbbellPair()),
  pushup_handles: immutableConfig(legacyBodyweight("push-up-handles", "pair", undefined, BODYWEIGHT_COUNT_ONLY_CONFIG_VERSION_V1)),
  seated_dumbbell_press: immutableConfig(legacyDumbbellPair()),
  one_arm_lateral_raise: immutableConfig(legacyPerSide()),
  one_arm_cable_triceps_extension: immutableConfig(legacyBand("one-arm-cable-extension")),
  overhead_single_arm_cable_triceps_extension_seated_90: immutableConfig(legacyBand("one-arm-overhead-cable-extension")),
  one_arm_cable_lateral_raise: immutableConfig(legacyBand("one-arm-cable-lateral-raise")),
  bent_over_one_arm_dumbbell_triceps_extension: immutableConfig(legacyPerSide()),
  one_arm_seated_cable_row: immutableConfig(legacyBand("one-arm-seated-cable-row")),
  pull_up: immutableConfig(legacyBodyweight("pull-up-bar", "bodyweight", 1)),
  hyperextension: immutableConfig({
    ...common(1, 2, "simultaneous", "dumbbell", "hyperextension-bench"),
    accountingKind: "external-per-implement-per-movement",
    resistanceType: "external",
    loadInput: "per-implement-kg",
    repsMeaning: "per-movement",
    implementsPerMovement: 1,
  }),
  one_arm_concentration_curl: immutableConfig(legacyPerSide()),
  incline_seated_rotating_dumbbell_curl: immutableConfig(legacyDumbbellPair("alternating")),
  supported_dumbbell_wrist_curl: immutableConfig(legacyPerSide()),
  barbell_wrist_curl: immutableConfig({
    ...common(1, 2, "simultaneous", "barbell", "barbell-wrist-curl"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  band_assisted_pull_up: immutableConfig(legacyBodyweight("pull-up-bar", "band-assisted", 1)),
  bulgarian_split_squat: immutableConfig(legacyDumbbellPairPerSide("split-squat-dumbbell-pair")),
  forward_dumbbell_lunge: immutableConfig(legacyDumbbellPairPerSide("lunge-dumbbell-pair")),
  goblet_squat: immutableConfig(legacySingleDumbbellPerMovement("goblet-hold")),
  dumbbell_crunch: immutableConfig(legacySingleDumbbellPerMovement("crunch-load")),
  dumbbell_russian_twist: immutableConfig(legacySingleDumbbellPerMovement("russian-twist-load")),
  front_foot_elevated_split_squat: immutableConfig(legacyDumbbellPairPerSide("front-foot-elevated-split-squat-dumbbell-pair")),
  romanian_deadlift: immutableConfig({
    ...common(1, 2, "simultaneous", "barbell", "romanian-deadlift"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  cable_leg_curl: immutableConfig(legacyBand("lower-pulley-leg-curl-cuff", "cable-stack")),
  barbell_hip_thrust: immutableConfig({
    ...common(1, 2, "simultaneous", "barbell", "hip-thrust-pad"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  cable_glute_kickback: immutableConfig(legacyBand("lower-pulley-ankle-cuff", "cable-stack")),
  single_leg_standing_calf_raise: immutableConfig(legacyPerSide("dumbbell", "single-leg-calf-raise")),
  seated_calf_raise: immutableConfig({
    ...common(1, 2, "simultaneous", "dumbbell", "seated-calf-raise-on-thighs"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  cable_hip_adduction: immutableConfig(legacyBand("lower-pulley-ankle-cuff-adduction", "cable-stack")),
  cable_hip_abduction: immutableConfig(legacyBand("lower-pulley-ankle-cuff-abduction", "cable-stack")),
  flat_dumbbell_bench_press: immutableConfig(legacyDumbbellPair()),
  dumbbell_front_raise_bilateral: immutableConfig(legacyDumbbellPair()),
  dumbbell_front_raise_alternating: immutableConfig(legacyDumbbellPair("alternating")),
  dumbbell_lateral_raise_bilateral: immutableConfig(legacyDumbbellPair()),
  barbell_upright_row: immutableConfig({
    ...common(1, 2, "simultaneous", "barbell", "upright-row-straight-bar"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  dumbbell_hammer_curl_bilateral: immutableConfig(legacyDumbbellPair()),
  dumbbell_hammer_curl_alternating: immutableConfig(legacyDumbbellPair("alternating")),
  dumbbell_supinated_curl_bilateral: immutableConfig(legacyDumbbellPair()),
  dumbbell_supinated_curl_alternating: immutableConfig(legacyDumbbellPair("alternating")),
  one_arm_dumbbell_row_bench_supported: immutableConfig(legacyPerSide("dumbbell", "bench-supported-row")),
  lying_single_arm_dumbbell_triceps_extension_flat: immutableConfig(legacyPerSide("dumbbell", "lying-triceps-extension-flat")),
  lying_two_hand_dumbbell_triceps_extension_flat: immutableConfig(legacySingleDumbbellPerMovement("lying-two-hand-triceps-extension-flat")),
  overhead_single_arm_dumbbell_triceps_extension_incline_30: immutableConfig(legacyPerSide("dumbbell", "overhead-triceps-extension-incline-30")),
  overhead_two_hand_dumbbell_triceps_extension_incline_30: immutableConfig(legacySingleDumbbellPerMovement("overhead-two-hand-triceps-extension-incline-30")),
  overhead_single_arm_dumbbell_triceps_extension_seated_90: immutableConfig(legacyPerSide("dumbbell", "overhead-triceps-extension-seated-90")),
  overhead_two_hand_dumbbell_triceps_extension_seated_90: immutableConfig(legacySingleDumbbellPerMovement("overhead-two-hand-triceps-extension-seated-90")),
  lying_ez_bar_triceps_extension_flat_0: immutableConfig({
    ...common(1, 2, "simultaneous", "ez-bar", "lying-triceps-extension-flat"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  lying_ez_bar_triceps_extension_incline_30: immutableConfig({
    ...common(1, 2, "simultaneous", "ez-bar", "lying-triceps-extension-incline-30"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  overhead_ez_bar_triceps_extension_seated_90: immutableConfig({
    ...common(1, 2, "simultaneous", "ez-bar", "overhead-triceps-extension-seated-90"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
  overhead_ez_bar_triceps_extension_seated_30: immutableConfig({
    ...common(1, 2, "simultaneous", "ez-bar", "overhead-triceps-extension-seated-30"),
    accountingKind: "external-complete-setup-per-movement",
    resistanceType: "external",
    loadInput: "complete-setup-kg",
    repsMeaning: "per-movement",
  }),
});

const CATALOG_SEMANTIC_CONFIG_VERSION_V2 = "bodycast-catalog-load-semantics-v2";
/** New snapshots use catalog category meaning; historical fallback remains V1. */
const catalogBodyweight = (equipmentId: string, setupId: string): Readonly<LoadConfigV1> =>
  immutableConfig(legacyBodyweight(equipmentId, setupId, undefined, CATALOG_SEMANTIC_CONFIG_VERSION_V2));
const catalogBodyweightPerSide = (equipmentId: string, setupId: string): Readonly<LoadConfigV1> =>
  immutableConfig({
    ...common(1, 2, "unilateral", equipmentId, setupId),
    configVersion: CATALOG_SEMANTIC_CONFIG_VERSION_V2,
    accountingKind: "bodyweight-reference-per-side",
    resistanceType: "bodyweight",
    loadInput: "bodyweight-reference",
    repsMeaning: "per-side",
  });

export const CATALOG_LOAD_CONFIGS_V2: Readonly<Partial<Record<
  CanonicalExerciseStableKey,
  Readonly<LoadConfigV1>
>>> = Object.freeze({
  pushup_handles: catalogBodyweight("push-up-handles", "pair"),
  knee_push_up_floor: catalogBodyweight("bodyweight", "knees-floor"),
  knee_push_up_hands_bench: catalogBodyweight("bodyweight", "knees-floor-hands-bench"),
  incline_push_up_hands_bench: catalogBodyweight("bodyweight", "straight-leg-hands-bench"),
  bulgarian_split_squat: catalogBodyweightPerSide("bodyweight", "rear-foot-elevated-split-squat"),
  goblet_squat: catalogBodyweight("bodyweight", "goblet-squat"),
  front_foot_elevated_split_squat: catalogBodyweightPerSide("bodyweight", "front-foot-elevated-split-squat"),
  band_assisted_pull_up: catalogBodyweight("pull-up-bar", "band-assisted"),
});

export function catalogLoadConfigV2ForStableKey(stableKey: string | null | undefined): LoadConfigV1 | null {
  if (!stableKey || !Object.hasOwn(CATALOG_LOAD_CONFIGS_V2, stableKey)) return null;
  return CATALOG_LOAD_CONFIGS_V2[stableKey as CanonicalExerciseStableKey] ?? null;
}

export type ConfigProvenanceV1 = {
  kind: "exercise-config" | "program-snapshot" | "session-snapshot"
    | "legacy-interpretation" | "set-override" | "bodyweight-observation"
    | "bodycast-as-of-model";
  version: string;
  stableKey?: string;
  sourceId?: string;
  localDate?: string;
  uncertaintyStatus?: "reported" | "not-reported";
};

export type BodyweightReferenceV1 =
  | {
      status: "observed";
      valueKg: number;
      localDate: string;
      source: "apple-health-shortcut";
      sourceId: string;
    }
  | {
      status: "nearest-observed";
      valueKg: number;
      /** Requested session local date; observationLocalDate is the actual sample date. */
      localDate: string;
      observationLocalDate: string;
      dayOffset: number;
      approximate: true;
      source: "apple-health-shortcut";
      sourceId: string;
    }
  | {
      status: "model-estimated";
      valueKg: number;
      localDate: string;
      source: "bodycast-as-of-model";
      sourceId: string;
      modelVersion: string;
      uncertainty: unknown | null;
    }
  | {
      status: "unavailable";
      valueKg: null;
      localDate: string;
      source: null;
      sourceId: null;
    };

export type LoadMetricV1<Unit extends string> = {
  value: number | null;
  unit: Unit;
  availability: "available" | "partial" | "unavailable";
  coverage: {
    eligibleRows: number;
    accountedRows: number;
    omittedRows: number;
    omittedReasons: Readonly<Record<string, number>>;
  };
  provenance: readonly ConfigProvenanceV1[];
};

export type LoadAccountingOutputV1 = {
  methodVersion: typeof LOAD_ACCOUNTING_METHOD_V1;
  externalLoadVolume: LoadMetricV1<"kg-repetitions">;
  bandNominalIndex: {
    perLoggedSide: LoadMetricV1<"nominal-kg-repetitions-per-logged-side">;
    leftSide: LoadMetricV1<"nominal-kg-repetitions-per-side">;
    rightSide: LoadMetricV1<"nominal-kg-repetitions-per-side">;
  };
  bodyweight: {
    sets: LoadMetricV1<"sets">;
    repetitions: LoadMetricV1<"repetitions">;
    reference: BodyweightReferenceV1;
    referenceVolume: LoadMetricV1<"bodyweight-reference-kg-repetitions">;
  };
  additionalLoad: LoadMetricV1<"kg-repetitions">;
  assistanceLoad: LoadMetricV1<"kg-repetitions">;
  identityCoverage: {
    customExercises: number;
    ambiguousExercises: number;
    unverifiedExercises: number;
  };
};

export type LoadAccountingSetInputV1 = {
  reps: number | null;
  weightKg: number | null;
  bandNominalResistanceKg: number | null;
  override?: unknown;
};

export type LoadAccountingExerciseInputV1 = {
  identity: IdentityEvidenceV1;
  resistanceHint?: ResistanceTypeV1 | null;
  configSnapshot?: unknown | null;
  configProvenance?: ConfigProvenanceV1;
  sets: readonly LoadAccountingSetInputV1[];
};

export type LoadAccountingSessionInputV1 = {
  localDate: string;
  exercises: readonly LoadAccountingExerciseInputV1[];
  bodyweightReference?: BodyweightReferenceV1;
};

export const LOAD_ACCOUNTING_BREAKDOWN_SCHEMA_V1 = "bodycast-load-accounting-breakdown-v1" as const;

export type LoadAccountingBreakdownCategoryV1 =
  | "externalLoadVolume"
  | "bandNominalPerLoggedSide"
  | "bandNominalLeftSide"
  | "bandNominalRightSide"
  | "bodyweightSets"
  | "bodyweightRepetitions"
  | "bodyweightReferenceVolume"
  | "additionalLoad"
  | "assistanceLoad";

export type LoadAccountingBreakdownBasisV1 =
  | "per-implement-kg"
  | "complete-setup-kg"
  | "nominal-kg-per-logged-side"
  | "bodyweight-reference"
  | "sets"
  | "repetitions"
  | "additional-load-kg"
  | "assistance-load-kg";

export type LoadAccountingBreakdownUnitV1 =
  | "kg-repetitions"
  | "nominal-kg-repetitions-per-logged-side"
  | "nominal-kg-repetitions-per-side"
  | "sets"
  | "repetitions"
  | "bodyweight-reference-kg-repetitions";

export type LoadAccountingBreakdownContributionV1 = {
  category: LoadAccountingBreakdownCategoryV1;
  basis: LoadAccountingBreakdownBasisV1;
  unit: LoadAccountingBreakdownUnitV1;
  value: number | null;
  effectiveMultiplier: number | null;
  availability: "available" | "unavailable";
  unavailableReason: OmitReason | null;
  provenance: ConfigProvenanceV1[];
};

export type LoadAccountingBreakdownRowV1 = {
  accountingMethodVersion: typeof LOAD_ACCOUNTING_METHOD_V1;
  sessionId: number;
  sessionExerciseId: number;
  exerciseOrder: number;
  exerciseName: string;
  stableKey: string | null;
  identityStatus: IdentityStatusV1;
  strengthSetId: number;
  setNumber: number;
  scalarReps: number | null;
  effectiveReps: number | null;
  asymmetricReps: { left: number; right: number } | null;
  enteredLoad: { externalKg: number | null; bandNominalKg: number | null };
  config: {
    sourceSnapshot: LoadConfigV1 | null;
    resolved: LoadConfigV1 | null;
    effective: LoadConfigV1 | null;
    provenance: ConfigProvenanceV1 | null;
    resolution: "resolved" | "unresolved";
    unavailableReason: OmitReason | null;
  };
  override: {
    snapshot: SetExecutionOverride | null;
    status: "absent" | "valid" | "invalid";
  };
  mechanics: {
    inventoryCount: 1 | 2;
    loadedSides: 1 | 2;
    execution: LoadConfigV1["execution"];
    implementsPerMovement: 1 | 2 | null;
    effectiveMultiplier: number;
  } | null;
  contributions: LoadAccountingBreakdownContributionV1[];
};

export type LoadAccountingBreakdownV1 = {
  schemaVersion: typeof LOAD_ACCOUNTING_BREAKDOWN_SCHEMA_V1;
  accountingMethodVersion: typeof LOAD_ACCOUNTING_METHOD_V1;
  rows: LoadAccountingBreakdownRowV1[];
};

type LoadAccountingBreakdownInputV1 = Omit<LoadAccountingSessionInputV1, "exercises"> & {
  sessionId: number;
  exercises: readonly (Omit<LoadAccountingExerciseInputV1, "sets"> & {
    sessionExerciseId: number;
    exerciseOrder: number;
    exerciseName: string;
    sets: readonly (LoadAccountingSetInputV1 & {
      strengthSetId: number;
      setNumber: number;
    })[];
  })[];
};

type OmitReason =
  | "unknown-identity"
  | "ambiguous-identity"
  | "unverified-identity"
  | "invalid-configuration"
  | "invalid-set-override"
  | "missing-load"
  | "invalid-load"
  | "missing-repetitions"
  | "missing-bodyweight-reference"
  | "unconfigured-bodyweight-equivalent"
  | "asymmetric-side-breakdown";

type MetricAccumulator = {
  eligible: number;
  accounted: number;
  total: number;
  omitted: Map<OmitReason, number>;
  provenance: Map<string, ConfigProvenanceV1>;
};

function accumulator(): MetricAccumulator {
  return {
    eligible: 0,
    accounted: 0,
    total: 0,
    omitted: new Map(),
    provenance: new Map(),
  };
}

function addProvenance(target: MetricAccumulator, provenance: ConfigProvenanceV1): void {
  const key = provenance.kind + ":" + provenance.version + ":" + (provenance.stableKey ?? "")
    + ":" + (provenance.localDate ?? "") + ":" + (provenance.sourceId ?? "");
  target.provenance.set(key, provenance);
}

function omit(target: MetricAccumulator, reason: OmitReason): void {
  target.eligible += 1;
  target.omitted.set(reason, (target.omitted.get(reason) ?? 0) + 1);
}

function contribute(
  target: MetricAccumulator,
  value: number,
  provenance: ConfigProvenanceV1,
): void {
  target.eligible += 1;
  target.accounted += 1;
  target.total += value;
  addProvenance(target, provenance);
}

function finishMetric<Unit extends string>(
  target: MetricAccumulator,
  unit: Unit,
): LoadMetricV1<Unit> {
  const omittedReasons = Object.fromEntries(
    [...target.omitted.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
  const availability = target.eligible === 0 || target.accounted === target.eligible
    ? "available"
    : target.accounted === 0 ? "unavailable" : "partial";
  return {
    value: target.accounted === 0 && target.eligible > 0 ? null : target.total,
    unit,
    availability,
    coverage: {
      eligibleRows: target.eligible,
      accountedRows: target.accounted,
      omittedRows: target.eligible - target.accounted,
      omittedReasons,
    },
    provenance: [...target.provenance.values()],
  };
}

function stableKeyIsCanonical(stableKey: string): stableKey is CanonicalExerciseStableKey {
  return canonicalKeys.has(stableKey);
}

export function legacyLoadConfigForIdentityV1(input: IdentityEvidenceV1): {
  config: Readonly<LoadConfigV1> | null;
  provenance: ConfigProvenanceV1 | null;
} {
  if (input.status !== "canonical-snapshot" && input.status !== "known-legacy") {
    return { config: null, provenance: null };
  }
  if (!input.stableKey || !stableKeyIsCanonical(input.stableKey)) {
    return { config: null, provenance: null };
  }
  const config = LEGACY_LOAD_CONFIGS_V1[input.stableKey] ?? null;
  return {
    config,
    provenance: config ? {
      kind: "legacy-interpretation",
      version: config.configVersion,
      stableKey: input.stableKey,
    } : null,
  };
}

function parsedOverride(value: unknown): SetExecutionOverrideV1 | null | "invalid" {
  if (value == null) return null;
  const parsed = setExecutionOverrideReadSchema.safeParse(value);
  if (!parsed.success) return "invalid";
  return normalizeSetExecutionOverride(parsed.data) ?? "invalid";
}

function repsForSet(
  reps: number | null,
  meaning: "per-side" | "per-movement" | "per-logged-side",
  loadedSides: 1 | 2,
  override: SetExecutionOverrideV1 | null,
): { total: number; left?: number; right?: number } | null {
  if (override?.reps) {
    if (meaning !== "per-side") return null;
    return {
      left: override.reps.left,
      right: override.reps.right,
      total: override.reps.left + override.reps.right,
    };
  }
  if (reps === null || !Number.isInteger(reps) || reps < 0) return null;
  if (meaning === "per-side") return { total: reps * loadedSides };
  return { total: reps };
}

function emptyReference(localDate: string): BodyweightReferenceV1 {
  return {
    status: "unavailable",
    valueKg: null,
    localDate,
    source: null,
    sourceId: null,
  };
}

function validReferenceForDate(
  reference: BodyweightReferenceV1 | undefined,
  localDate: string,
): reference is Exclude<BodyweightReferenceV1, { status: "unavailable" }> {
  return reference !== undefined
    && reference.status !== "unavailable"
    && reference.localDate === localDate
    && Number.isFinite(reference.valueKg)
    && reference.valueKg > 0;
}

type ResolvedExercise = {
  config: LoadConfigV1 | null;
  provenance: ConfigProvenanceV1 | null;
  omittedReason: OmitReason | null;
  legacyLoadAdapter: "external-to-bodyweight" | "bodyweight-to-external" | "band-to-external" | "external-to-band" | null;
};

function legacyConfigForCategoryAdapter(
  source: LoadConfigV1,
  target: ResistanceTypeV1,
): { config: LoadConfigV1; adapter: NonNullable<ResolvedExercise["legacyLoadAdapter"]> } | null {
  if (target === "external" && source.resistanceType === "bodyweight") {
    const base = { ...source };
    delete base.bodyweightFraction;
    const config = loadConfigV1Schema.safeParse({
      ...base,
      accountingKind: source.repsMeaning === "per-side"
        ? "external-per-implement-per-side" : "external-per-implement-per-movement",
      resistanceType: "external",
      loadInput: source.repsMeaning === "per-side" ? "per-implement-kg" : "per-implement-kg",
      ...(source.repsMeaning === "per-movement" ? { implementsPerMovement: 1 } : {}),
    });
    return config.success ? { config: config.data, adapter: "bodyweight-to-external" } : null;
  }
  if (target === "external" && source.resistanceType === "band-nominal") {
    const config = loadConfigV1Schema.safeParse({
      ...source,
      accountingKind: source.repsMeaning === "per-side"
        ? "external-per-implement-per-side" : "external-complete-setup-per-movement",
      resistanceType: "external",
      loadInput: source.repsMeaning === "per-side" ? "per-implement-kg" : "complete-setup-kg",
      repsMeaning: source.repsMeaning === "per-side" ? "per-side" : "per-movement",
    });
    return config.success ? { config: config.data, adapter: "band-to-external" } : null;
  }
  if (target === "band-nominal" && source.resistanceType === "external" && source.repsMeaning === "per-side") {
    const config = loadConfigV1Schema.safeParse({
      ...source,
      accountingKind: "band-nominal-per-side",
      resistanceType: "band-nominal",
      loadInput: "nominal-kg-per-logged-side",
    });
    return config.success ? { config: config.data, adapter: "external-to-band" } : null;
  }
  return null;
}

function resolveExercise(input: LoadAccountingExerciseInputV1): ResolvedExercise {
  if (input.configSnapshot !== undefined && input.configSnapshot !== null) {
    const parsed = loadConfigV1Schema.safeParse(input.configSnapshot);
    if (!parsed.success) {
      return { config: null, provenance: null, omittedReason: "invalid-configuration", legacyLoadAdapter: null };
    }
    const catalogBodyweightConfig = catalogLoadConfigV2ForStableKey(input.identity.stableKey);
    if (parsed.data.configVersion === LEGACY_LOAD_INTERPRETATION_V1
        && parsed.data.resistanceType === "external"
        && input.resistanceHint === "bodyweight"
        && catalogBodyweightConfig?.resistanceType === "bodyweight") {
      return {
        config: catalogBodyweightConfig as LoadConfigV1,
        provenance: {
          kind: "legacy-interpretation",
          version: "bodycast-historical-load-entry-v1-category-adapter-v2",
          stableKey: input.identity.stableKey ?? undefined,
        },
        omittedReason: null,
        legacyLoadAdapter: "external-to-bodyweight",
      };
    }
    if (parsed.data.configVersion === LEGACY_LOAD_INTERPRETATION_V1
        && input.resistanceHint !== null && input.resistanceHint !== undefined
        && parsed.data.resistanceType !== input.resistanceHint) {
      const adapted = legacyConfigForCategoryAdapter(parsed.data, input.resistanceHint);
      if (!adapted) return { config: null, provenance: null, omittedReason: "invalid-configuration", legacyLoadAdapter: null };
      return {
        config: adapted.config,
        provenance: {
          kind: "legacy-interpretation",
          version: "bodycast-historical-load-entry-v1-category-adapter-v2",
          stableKey: input.identity.stableKey ?? undefined,
        },
        omittedReason: null,
        legacyLoadAdapter: adapted.adapter,
      };
    }
    const provenance = input.configProvenance ?? {
      kind: "session-snapshot" as const,
      version: parsed.data.configVersion,
      stableKey: input.identity.stableKey ?? undefined,
    };
    return { config: parsed.data, provenance, omittedReason: null, legacyLoadAdapter: null };
  }
  const legacy = legacyLoadConfigForIdentityV1(input.identity);
  if (legacy.config && legacy.provenance) {
    return { config: legacy.config, provenance: legacy.provenance, omittedReason: null, legacyLoadAdapter: null };
  }
  const reason: OmitReason = input.identity.status === "ambiguous"
    ? "ambiguous-identity"
    : input.identity.status === "unverified" ? "unverified-identity" : "unknown-identity";
  return { config: null, provenance: null, omittedReason: reason, legacyLoadAdapter: null };
}

function effectiveConfig(
  config: LoadConfigV1,
  override: SetExecutionOverrideV1 | null,
): LoadConfigV1 | null {
  if (!override) return config;
  const merged: Record<string, unknown> = {
    ...config,
    inventoryCount: override.inventoryCount ?? config.inventoryCount,
    loadedSides: override.loadedSides ?? config.loadedSides,
    execution: override.execution ?? config.execution,
    loadInput: override.loadInput ?? config.loadInput,
    repsMeaning: override.repsMeaning ?? config.repsMeaning,
    equipment: {
      ...config.equipment,
      setupId: override.equipmentSetupId ?? config.equipment.setupId,
    },
  };
  if ("implementsPerMovement" in config || override.implementsPerMovement !== undefined) {
    merged.implementsPerMovement = override.implementsPerMovement
      ?? ("implementsPerMovement" in config ? config.implementsPerMovement : undefined);
  }
  if (config.resistanceType === "external") {
    merged.accountingKind = merged.loadInput === "complete-setup-kg"
      ? "external-complete-setup-per-movement"
      : merged.repsMeaning === "per-side"
        ? config.accountingKind === "external-per-implement-pair-per-side" && merged.inventoryCount === 2 && merged.loadedSides === 2
          ? "external-per-implement-pair-per-side"
          : "external-per-implement-per-side"
        : "external-per-implement-per-movement";
  } else if (config.resistanceType === "band-nominal") {
    merged.accountingKind = merged.repsMeaning === "per-side"
      ? "band-nominal-per-side"
      : "band-nominal-per-logged-side";
  } else {
    merged.accountingKind = merged.repsMeaning === "per-side"
      ? "bodyweight-reference-per-side"
      : "bodyweight-reference-per-movement";
  }
  const parsed = loadConfigV1Schema.safeParse(merged);
  return parsed.success ? parsed.data : null;
}

function configMatchesResistanceHint(
  config: LoadConfigV1 | null,
  hint: ResistanceTypeV1 | null | undefined,
): boolean {
  return config === null || hint == null || config.resistanceType === hint;
}

function appendIdentityIssue(
  counts: LoadAccountingOutputV1["identityCoverage"],
  status: IdentityStatusV1,
): void {
  if (status === "custom") counts.customExercises += 1;
  if (status === "ambiguous") counts.ambiguousExercises += 1;
  if (status === "unverified") counts.unverifiedExercises += 1;
}

/**
 * Pure calculator. StrengthSet.reps remains intact for old consumers; an
 * asymmetric override replaces it completely for this method version.
 */
function implementsPerMovementForBreakdown(
  config: LoadConfigV1,
): 1 | 2 | null {
  return config.accountingKind === "external-per-implement-per-movement"
    ? config.implementsPerMovement
    : null;
}

type BreakdownTarget = {
  accumulator: MetricAccumulator;
  category: LoadAccountingBreakdownCategoryV1;
  unit: LoadAccountingBreakdownUnitV1;
  fallbackBasis: LoadAccountingBreakdownBasisV1;
};

function calculateLoadAccountingCoreV1(
  input: LoadAccountingSessionInputV1,
  captureBreakdown: boolean,
): { result: LoadAccountingOutputV1; rows: LoadAccountingBreakdownRowV1[] } {
  const external = accumulator();
  const bandLoggedSide = accumulator();
  const bandLeft = accumulator();
  const bandRight = accumulator();
  const bodyweightSets = accumulator();
  const bodyweightReps = accumulator();
  const bodyweightReferenceVolume = accumulator();
  const additional = accumulator();
  const assistance = accumulator();
  const identityCoverage = {
    customExercises: 0,
    ambiguousExercises: 0,
    unverifiedExercises: 0,
  };
  const reference = validReferenceForDate(input.bodyweightReference, input.localDate)
    ? input.bodyweightReference
    : emptyReference(input.localDate);
  const rows: LoadAccountingBreakdownRowV1[] = [];
  const breakdownInput = input as Partial<LoadAccountingBreakdownInputV1>;

  function targetFor(target: MetricAccumulator): BreakdownTarget {
    if (target === external) return {
      accumulator: target, category: "externalLoadVolume", unit: "kg-repetitions",
      fallbackBasis: "per-implement-kg",
    };
    if (target === bandLoggedSide) return {
      accumulator: target, category: "bandNominalPerLoggedSide",
      unit: "nominal-kg-repetitions-per-logged-side",
      fallbackBasis: "nominal-kg-per-logged-side",
    };
    if (target === bandLeft) return {
      accumulator: target, category: "bandNominalLeftSide",
      unit: "nominal-kg-repetitions-per-side", fallbackBasis: "nominal-kg-per-logged-side",
    };
    if (target === bandRight) return {
      accumulator: target, category: "bandNominalRightSide",
      unit: "nominal-kg-repetitions-per-side", fallbackBasis: "nominal-kg-per-logged-side",
    };
    if (target === bodyweightSets) return {
      accumulator: target, category: "bodyweightSets", unit: "sets", fallbackBasis: "sets",
    };
    if (target === bodyweightReps) return {
      accumulator: target, category: "bodyweightRepetitions", unit: "repetitions",
      fallbackBasis: "repetitions",
    };
    if (target === bodyweightReferenceVolume) return {
      accumulator: target, category: "bodyweightReferenceVolume",
      unit: "bodyweight-reference-kg-repetitions", fallbackBasis: "bodyweight-reference",
    };
    if (target === additional) return {
      accumulator: target, category: "additionalLoad", unit: "kg-repetitions",
      fallbackBasis: "additional-load-kg",
    };
    return {
      accumulator: target, category: "assistanceLoad", unit: "kg-repetitions",
      fallbackBasis: "assistance-load-kg",
    };
  }

  function emit(
    row: LoadAccountingBreakdownRowV1 | null,
    target: MetricAccumulator,
    state: {
      value: number | null;
      reason: OmitReason | null;
      config: LoadConfigV1 | null;
      effectiveMultiplier: number | null;
      provenance: ConfigProvenanceV1 | null;
      additionalProvenance?: ConfigProvenanceV1;
    },
  ): void {
    if (!row) return;
    const targetInfo = targetFor(target);
    const provenance = [
      ...(state.provenance ? [state.provenance] : []),
      ...(state.additionalProvenance ? [state.additionalProvenance] : []),
    ];
    const basis = targetInfo.category === "additionalLoad" || targetInfo.category === "assistanceLoad"
      || targetInfo.category === "bodyweightSets" || targetInfo.category === "bodyweightRepetitions"
      ? targetInfo.fallbackBasis
      : state.config?.loadInput ?? targetInfo.fallbackBasis;
    row.contributions.push({
      category: targetInfo.category,
      basis,
      unit: targetInfo.unit,
      value: state.value,
      effectiveMultiplier: state.effectiveMultiplier,
      availability: state.reason === null ? "available" : "unavailable",
      unavailableReason: state.reason,
      provenance,
    });
  }

  function omitWithBreakdown(
    target: MetricAccumulator,
    reason: OmitReason,
    row: LoadAccountingBreakdownRowV1 | null,
    config: LoadConfigV1 | null,
    provenance: ConfigProvenanceV1 | null,
  ): void {
    omit(target, reason);
    emit(row, target, {
      value: null, reason, config,
      effectiveMultiplier: row?.mechanics?.effectiveMultiplier ?? null,
      provenance,
    });
  }

  function contributeWithBreakdown(
    target: MetricAccumulator,
    value: number,
    provenance: ConfigProvenanceV1,
    row: LoadAccountingBreakdownRowV1 | null,
    config: LoadConfigV1,
    effectiveMultiplier: number,
    additionalProvenance?: ConfigProvenanceV1,
  ): void {
    const category = targetFor(target).category;
    // Preserve historical raw overrides, but never label an unrepresentable
    // additional/assistance load or aggregate as available (JSON serializes Infinity as null).
    if ((category === "additionalLoad" || category === "assistanceLoad")
        && (!Number.isFinite(value) || !Number.isFinite(target.total + value))) {
      omitWithBreakdown(target, "invalid-load", row, config, provenance);
      return;
    }
    contribute(target, value, provenance);
    emit(row, target, {
      value, reason: null, config, effectiveMultiplier, provenance, additionalProvenance,
    });
  }

  for (const exercise of input.exercises) {
    appendIdentityIssue(identityCoverage, exercise.identity.status);
    const resolved = resolveExercise(exercise);
    const hint = exercise.resistanceHint ?? null;
    const candidateResistance = resolved.config?.resistanceType ?? hint;
    if (!resolved.config && candidateResistance === null) continue;

    const sourceConfig = exercise.configSnapshot == null
      ? null
      : loadConfigV1Schema.safeParse(exercise.configSnapshot);
    const sourceSnapshot = sourceConfig?.success ? sourceConfig.data : null;

    for (const set of exercise.sets) {
      let row: LoadAccountingBreakdownRowV1 | null = null;
      if (captureBreakdown) {
        const breakdownExercise = exercise as LoadAccountingBreakdownInputV1["exercises"][number];
        const breakdownSet = set as LoadAccountingBreakdownInputV1["exercises"][number]["sets"][number];
        row = {
          accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1,
          sessionId: breakdownInput.sessionId!,
          sessionExerciseId: breakdownExercise.sessionExerciseId,
          exerciseOrder: breakdownExercise.exerciseOrder,
          exerciseName: breakdownExercise.exerciseName,
          stableKey: exercise.identity.stableKey,
          identityStatus: exercise.identity.status,
          strengthSetId: breakdownSet.strengthSetId,
          setNumber: breakdownSet.setNumber,
          scalarReps: set.reps,
          effectiveReps: null,
          asymmetricReps: null,
          enteredLoad: {
            externalKg: set.weightKg,
            bandNominalKg: set.bandNominalResistanceKg,
          },
          config: {
            sourceSnapshot,
            resolved: resolved.config,
            effective: null,
            provenance: resolved.provenance,
            resolution: resolved.config ? "resolved" : "unresolved",
            unavailableReason: resolved.omittedReason,
          },
          override: { snapshot: null, status: "absent" },
          mechanics: null,
          contributions: [],
        };
        rows.push(row);
      }

      const candidate = candidateResistance;
      const targets = candidate === "external" ? [external]
        : candidate === "band-nominal" ? [bandLoggedSide]
          : candidate === "bodyweight"
            ? [bodyweightSets, bodyweightReps, bodyweightReferenceVolume, additional, assistance]
            : [];

      if (!resolved.config || !resolved.provenance) {
        const reason = resolved.omittedReason ?? "unknown-identity";
        for (const target of targets) omitWithBreakdown(target, reason, row, null, null);
        continue;
      }
      if (!configMatchesResistanceHint(resolved.config, hint)) {
        for (const target of targets) omitWithBreakdown(target, "invalid-configuration", row, resolved.config, resolved.provenance);
        continue;
      }
      const rawOverride = set.override == null ? null : setExecutionOverrideReadSchema.safeParse(set.override);
      const parsed = parsedOverride(set.override);
      if (row) row.override = {
        snapshot: rawOverride === null ? null : rawOverride.success ? rawOverride.data : null,
        status: parsed === "invalid" ? "invalid" : parsed ? "valid" : "absent",
      };
      if (parsed === "invalid") {
        for (const target of targets) omitWithBreakdown(target, "invalid-set-override", row, resolved.config, resolved.provenance);
        continue;
      }
      const override = parsed;
      const adaptedSourceFieldsConflict = (resolved.legacyLoadAdapter === "external-to-band"
        || resolved.legacyLoadAdapter === "band-to-external")
        && set.weightKg !== null && set.bandNominalResistanceKg !== null;
      if (adaptedSourceFieldsConflict) {
        for (const target of targets) omitWithBreakdown(target, "invalid-load", row, resolved.config, resolved.provenance);
        continue;
      }
      const config = effectiveConfig(resolved.config, override);
      if (!config) {
        for (const target of targets) omitWithBreakdown(target, "invalid-set-override", row, resolved.config, resolved.provenance);
        continue;
      }
      if (row) row.config.effective = config;

      const reps = repsForSet(set.reps, config.repsMeaning, config.loadedSides, override);
      if (reps === null) {
        const reason = override?.reps ? "invalid-set-override" : "missing-repetitions";
        for (const target of targets) omitWithBreakdown(target, reason, row, config, resolved.provenance);
        continue;
      }
      if (row) {
        row.effectiveReps = reps.total;
        row.asymmetricReps = reps.left === undefined || reps.right === undefined
          ? null : { left: reps.left, right: reps.right };
      }
      const provenance: ConfigProvenanceV1 = override
        ? { kind: "set-override", version: config.configVersion, stableKey: exercise.identity.stableKey ?? undefined }
        : resolved.provenance;
      const actualReps = reps.total;

      if (config.resistanceType === "external") {
        const multiplier = config.loadInput === "complete-setup-kg"
          ? 1
          : config.repsMeaning === "per-movement" && "implementsPerMovement" in config
            ? config.implementsPerMovement
            : config.accountingKind === "external-per-implement-pair-per-side"
              ? config.inventoryCount
              : 1;
        if (row) row.mechanics = {
          inventoryCount: config.inventoryCount,
          loadedSides: config.loadedSides,
          execution: config.execution,
          implementsPerMovement: implementsPerMovementForBreakdown(config),
          effectiveMultiplier: multiplier,
        };
        if (resolved.legacyLoadAdapter === "bodyweight-to-external"
            && (override?.assistanceLoadKg !== undefined || override?.additionalLoadKg === undefined)) {
          omitWithBreakdown(external, override?.assistanceLoadKg !== undefined ? "invalid-set-override" : "missing-load", row, config, provenance);
          continue;
        }
        const externalLoadKg = resolved.legacyLoadAdapter === "band-to-external"
          ? set.bandNominalResistanceKg
          : resolved.legacyLoadAdapter === "bodyweight-to-external"
            ? override?.additionalLoadKg ?? null : set.weightKg;
        if (externalLoadKg === null || !Number.isFinite(externalLoadKg)) {
          omitWithBreakdown(external, "missing-load", row, config, provenance);
          continue;
        }
        if (externalLoadKg < 0) {
          omitWithBreakdown(external, "invalid-load", row, config, provenance);
          continue;
        }
        contributeWithBreakdown(
          external, externalLoadKg * actualReps * multiplier, provenance, row, config, multiplier,
        );
      } else if (config.resistanceType === "band-nominal") {
        if (row) row.mechanics = {
          inventoryCount: config.inventoryCount,
          loadedSides: config.loadedSides,
          execution: config.execution,
          implementsPerMovement: implementsPerMovementForBreakdown(config),
          effectiveMultiplier: 1,
        };
        const bandLoadTargets = config.repsMeaning === "per-side"
          ? [bandLeft, bandRight]
          : [bandLoggedSide];
        const bandLoadKg = resolved.legacyLoadAdapter === "external-to-band"
          ? set.weightKg : set.bandNominalResistanceKg;
        if (bandLoadKg === null || !Number.isFinite(bandLoadKg)) {
          for (const target of bandLoadTargets) {
            omitWithBreakdown(target, "missing-load", row, config, provenance);
          }
          continue;
        }
        if (bandLoadKg < 0) {
          for (const target of bandLoadTargets) {
            omitWithBreakdown(target, "invalid-load", row, config, provenance);
          }
          continue;
        }
        if (override?.reps) {
          if (config.repsMeaning !== "per-side") {
            omitWithBreakdown(bandLoggedSide, "asymmetric-side-breakdown", row, config, provenance);
            continue;
          }
          omitWithBreakdown(bandLoggedSide, "asymmetric-side-breakdown", row, config, provenance);
          contributeWithBreakdown(
              bandLeft, bandLoadKg * override.reps.left,
            provenance, row, config, 1,
          );
          contributeWithBreakdown(
              bandRight, bandLoadKg * override.reps.right,
            provenance, row, config, 1,
          );
        } else {
          if (set.reps === null || !Number.isInteger(set.reps) || set.reps < 0) {
            for (const target of bandLoadTargets) {
              omitWithBreakdown(target, "missing-repetitions", row, config, provenance);
            }
            continue;
          }
          if (config.repsMeaning === "per-side") {
            // Scalar reps mean the same count on both loaded sides. Keep each
            // side as a separate nominal-band category, while the session UI
            // may display their sum as the two-sided total.
            contributeWithBreakdown(
              bandLeft, bandLoadKg * set.reps, provenance, row, config, 1,
            );
            contributeWithBreakdown(
              bandRight, bandLoadKg * set.reps, provenance, row, config, 1,
            );
          } else {
            omitWithBreakdown(bandLeft, "asymmetric-side-breakdown", row, config, provenance);
            omitWithBreakdown(bandRight, "asymmetric-side-breakdown", row, config, provenance);
            contributeWithBreakdown(
              bandLoggedSide, bandLoadKg * set.reps, provenance, row, config, 1,
            );
          }
        }
      } else {
        const referenceMultiplier = config.bodyweightFraction;
        if (row) row.mechanics = {
          inventoryCount: config.inventoryCount,
          loadedSides: config.loadedSides,
          execution: config.execution,
          implementsPerMovement: implementsPerMovementForBreakdown(config),
          effectiveMultiplier: referenceMultiplier ?? 1,
        };
        contributeWithBreakdown(bodyweightSets, 1, provenance, row, config, 1);
        contributeWithBreakdown(bodyweightReps, actualReps, provenance, row, config, 1);
        if (referenceMultiplier === undefined) {
          omitWithBreakdown(
            bodyweightReferenceVolume, "unconfigured-bodyweight-equivalent", row, config, provenance,
          );
        } else if (validReferenceForDate(reference, input.localDate)) {
          const referenceProvenance: ConfigProvenanceV1 = reference.status === "observed"
            || reference.status === "nearest-observed"
            ? {
              kind: "bodyweight-observation",
              version: reference.status === "nearest-observed"
                ? "apple-health-shortcut-nearest-v2" : reference.source,
              sourceId: reference.sourceId,
              localDate: reference.status === "nearest-observed"
                ? reference.observationLocalDate : reference.localDate,
              stableKey: exercise.identity.stableKey ?? undefined,
            }
            : {
              kind: "bodycast-as-of-model",
              version: reference.modelVersion,
              sourceId: reference.sourceId,
              localDate: reference.localDate,
              uncertaintyStatus: reference.uncertainty === null ? "not-reported" : "reported",
              stableKey: exercise.identity.stableKey ?? undefined,
            };
          contributeWithBreakdown(
            bodyweightReferenceVolume,
            reference.valueKg * referenceMultiplier * actualReps,
            provenance, row, config, referenceMultiplier, referenceProvenance,
          );
          addProvenance(bodyweightReferenceVolume, referenceProvenance);
        } else {
          omitWithBreakdown(
            bodyweightReferenceVolume, "missing-bodyweight-reference", row, config, provenance,
          );
        }
        const additionalLoadKg = override?.additionalLoadKg
          ?? (resolved.legacyLoadAdapter === "external-to-bodyweight" ? set.weightKg ?? undefined : undefined);
        const assistanceLoadKg = override?.assistanceLoadKg;
        if (additionalLoadKg === undefined) {
          omitWithBreakdown(additional, "missing-load", row, config, provenance);
        } else {
          contributeWithBreakdown(additional, additionalLoadKg * actualReps, provenance, row, config, 1);
        }
        if (assistanceLoadKg === undefined) {
          omitWithBreakdown(assistance, "missing-load", row, config, provenance);
        } else {
          contributeWithBreakdown(assistance, assistanceLoadKg * actualReps, provenance, row, config, 1);
        }
      }
    }
  }

  return {
    result: {
      methodVersion: LOAD_ACCOUNTING_METHOD_V1,
      externalLoadVolume: finishMetric(external, "kg-repetitions"),
      bandNominalIndex: {
        perLoggedSide: finishMetric(bandLoggedSide, "nominal-kg-repetitions-per-logged-side"),
        leftSide: finishMetric(bandLeft, "nominal-kg-repetitions-per-side"),
        rightSide: finishMetric(bandRight, "nominal-kg-repetitions-per-side"),
      },
      bodyweight: {
        sets: finishMetric(bodyweightSets, "sets"),
        repetitions: finishMetric(bodyweightReps, "repetitions"),
        reference,
        referenceVolume: finishMetric(
          bodyweightReferenceVolume,
          "bodyweight-reference-kg-repetitions",
        ),
      },
      additionalLoad: finishMetric(additional, "kg-repetitions"),
      assistanceLoad: finishMetric(assistance, "kg-repetitions"),
      identityCoverage,
    },
    rows,
  };
}

/**
 * Pure aggregate calculator. StrengthSet.reps remains intact for old consumers;
 * an asymmetric override replaces it completely for this method version.
 */
export function calculateLoadAccountingV1(
  input: LoadAccountingSessionInputV1,
): LoadAccountingOutputV1 {
  return calculateLoadAccountingCoreV1(input, false).result;
}

export function calculateLoadAccountingWithBreakdownV1(
  input: LoadAccountingBreakdownInputV1,
): { result: LoadAccountingOutputV1; breakdown: LoadAccountingBreakdownV1 } {
  if (!Number.isInteger(input.sessionId) || input.sessionId <= 0) {
    throw new Error("Stage 02 breakdown requires a persisted session id");
  }
  for (const exercise of input.exercises) {
    if (!Number.isInteger(exercise.sessionExerciseId) || exercise.sessionExerciseId <= 0
        || !Number.isInteger(exercise.exerciseOrder) || exercise.exerciseOrder < 0
        || !exercise.exerciseName.trim()) {
      throw new Error("Stage 02 breakdown requires persisted exercise identity and order");
    }
    for (const set of exercise.sets) {
      if (!Number.isInteger(set.strengthSetId) || set.strengthSetId <= 0
          || !Number.isInteger(set.setNumber) || set.setNumber <= 0) {
        throw new Error("Stage 02 breakdown requires persisted set identity and order");
      }
    }
  }
  const calculated = calculateLoadAccountingCoreV1(input, true);
  return {
    result: calculated.result,
    breakdown: {
      schemaVersion: LOAD_ACCOUNTING_BREAKDOWN_SCHEMA_V1,
      accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1,
      rows: calculated.rows,
    },
  };
}
