import type { CanonicalExerciseStableKey } from "./canonical-exercise-identity";
import type { LoadConfigV1 } from "./load-accounting-v1";

/**
 * Legacy and catalog load configs. Moved out of load-accounting-v1.ts so that file stays
 * under its recorded line count; load-accounting-v1.ts re-exports every name below.
 */
export const LEGACY_LOAD_INTERPRETATION_V1 = "bodycast-historical-load-entry-v1" as const;
export const BODYWEIGHT_COUNT_ONLY_CONFIG_VERSION_V1 = "bodycast-bodyweight-count-only-v1" as const;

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
  forward_dumbbell_lunge: catalogBodyweightPerSide("bodyweight", "forward-lunge"),
  goblet_squat: catalogBodyweight("bodyweight", "goblet-squat"),
  front_foot_elevated_split_squat: catalogBodyweightPerSide("bodyweight", "front-foot-elevated-split-squat"),
  chair_sit_to_stand: catalogBodyweight("bodyweight", "chair-sit-to-stand"),
  supported_shallow_reverse_lunge: catalogBodyweightPerSide("bodyweight", "supported-shallow-reverse-lunge"),
  single_leg_standing_calf_raise: catalogBodyweightPerSide("bodyweight", "single-leg-standing-calf-raise"),
  supported_standing_calf_raise: catalogBodyweight("bodyweight", "supported-standing-calf-raise"),
  band_assisted_pull_up: catalogBodyweight("pull-up-bar", "band-assisted"),
});

export function catalogLoadConfigV2ForStableKey(stableKey: string | null | undefined): LoadConfigV1 | null {
  if (!stableKey || !Object.hasOwn(CATALOG_LOAD_CONFIGS_V2, stableKey)) return null;
  return CATALOG_LOAD_CONFIGS_V2[stableKey as CanonicalExerciseStableKey] ?? null;
}
