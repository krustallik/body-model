import {
  CANONICAL_EXERCISE_IDENTITIES,
  type CanonicalExerciseStableKey,
} from "./canonical-exercise-identity";
import type { AnatomyIdV2 } from "./body-map-catalog-v2";

/** Current qualitative exercise-to-anatomy crosswalk; it is not a muscle-dose model. */
export const EXERCISE_ANATOMY_MAPPING_V3_LEGACY_VERSION = "bodycast-exercise-anatomy-mapping-v3.0.0" as const;
/** Preserve the former public name for callers that construct v3.0 snapshots. */
export const EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION = EXERCISE_ANATOMY_MAPPING_V3_LEGACY_VERSION;
export const EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION = "bodycast-exercise-anatomy-mapping-v3.1.0" as const;
export const EXERCISE_ANATOMY_MAPPING_V3_VERSION = "bodycast-exercise-anatomy-mapping-v3.2.0" as const;
export const EXERCISE_ANATOMY_TAXONOMY_V3_VERSION = "bodycast-anatomy-taxonomy-v2" as const;
export const EXERCISE_ANATOMY_SNAPSHOT_V3_CONTRACT = "bodycast-exercise-anatomy-snapshot-v3" as const;
export const EXERCISE_ANATOMY_SNAPSHOT_V3_PROPERTY = "anatomyMappingSnapshotV3" as const;

export type ExerciseAnatomyRoleV3 = "primary-mover" | "secondary-mover";
export type ExerciseAnatomyMappingV3Target = {
  anatomyId: AnatomyIdV2;
  role: ExerciseAnatomyRoleV3;
  /** Targets are broad and technique-specific contributions are not logged. */
  coverage: "partial";
};
export type ExerciseAnatomyMappingV3 = {
  mappingVersion: typeof EXERCISE_ANATOMY_MAPPING_V3_VERSION | typeof EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION | typeof EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION;
  taxonomyVersion: typeof EXERCISE_ANATOMY_TAXONOMY_V3_VERSION;
  stableKey: CanonicalExerciseStableKey;
  coverage: "partial";
  movementConvention: { known: readonly string[]; notRecorded: readonly string[] };
  targets: readonly ExerciseAnatomyMappingV3Target[];
};
export type ExerciseAnatomySnapshotV3 = {
  contractVersion: typeof EXERCISE_ANATOMY_SNAPSHOT_V3_CONTRACT;
  mappingVersion: typeof EXERCISE_ANATOMY_MAPPING_V3_VERSION | typeof EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION | typeof EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION;
  taxonomyVersion: typeof EXERCISE_ANATOMY_TAXONOMY_V3_VERSION;
  stableKey: CanonicalExerciseStableKey;
  availability: "available";
  coverage: "partial";
  movementConvention: ExerciseAnatomyMappingV3["movementConvention"];
  targets: readonly ExerciseAnatomyMappingV3Target[];
};

type MappingDefinition = {
  stableKey: CanonicalExerciseStableKey;
  primary: readonly AnatomyIdV2[];
  secondary?: readonly AnatomyIdV2[];
};

const definitions = [
  { stableKey: "incline_dumbbell_press_30deg", primary: ["pectoralis_major_clavicular_head", "deltoid_anterior"], secondary: ["triceps_brachii", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "flat_dumbbell_fly", primary: ["pectoralis_major", "pectoralis_major_sternocostal_head"], secondary: ["deltoid_anterior", "rotator_cuff"] },
  { stableKey: "pushup_handles", primary: ["pectoralis_major", "triceps_brachii"], secondary: ["deltoid_anterior", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "seated_dumbbell_press", primary: ["deltoid"], secondary: ["triceps_brachii", "pectoralis_major_clavicular_head", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "one_arm_lateral_raise", primary: ["deltoid_middle"], secondary: ["rotator_cuff"] },
  { stableKey: "one_arm_cable_triceps_extension", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_single_arm_cable_triceps_extension_seated_90", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "one_arm_cable_lateral_raise", primary: ["deltoid_middle"], secondary: ["rotator_cuff"] },
  { stableKey: "bent_over_one_arm_dumbbell_triceps_extension", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "one_arm_seated_cable_row", primary: ["latissimus_dorsi", "trapezius_middle", "rhomboid_region"], secondary: ["biceps_brachii", "deltoid_posterior", "rotator_cuff", "forearm_extensor_region"] },
  { stableKey: "pull_up", primary: ["latissimus_dorsi"], secondary: ["trapezius_middle", "biceps_brachii", "brachialis", "rotator_cuff", "forearm_extensor_region"] },
  { stableKey: "band_assisted_pull_up", primary: ["latissimus_dorsi"], secondary: ["trapezius_middle", "biceps_brachii", "rotator_cuff", "forearm_extensor_region"] },
  { stableKey: "hyperextension", primary: ["erector_spinae", "gluteus_maximus", "hamstrings"] },
  { stableKey: "one_arm_concentration_curl", primary: ["biceps_brachii"], secondary: ["brachialis", "brachioradialis", "forearm_extensor_region"] },
  { stableKey: "incline_seated_rotating_dumbbell_curl", primary: ["biceps_brachii"], secondary: ["brachialis", "forearm_extensor_region"] },
  { stableKey: "supported_dumbbell_wrist_curl", primary: ["forearm_flexor_region"] },
  { stableKey: "barbell_wrist_curl", primary: ["forearm_flexor_region"] },
  { stableKey: "bulgarian_split_squat", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["posterior_thigh", "calf_complex", "abdominal_wall", "transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"] },
  { stableKey: "forward_dumbbell_lunge", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["posterior_thigh", "calf_complex", "abdominal_wall", "transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"] },
  { stableKey: "goblet_squat", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["adductor_region", "abdominal_wall", "transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment"] },
  { stableKey: "dumbbell_crunch", primary: ["rectus_abdominis"], secondary: ["external_oblique", "internal_oblique", "transversus_abdominis"] },
  { stableKey: "dumbbell_russian_twist", primary: ["external_oblique", "internal_oblique"], secondary: ["rectus_abdominis", "transversus_abdominis"] },
  { stableKey: "front_foot_elevated_split_squat", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["posterior_thigh", "calf_complex", "transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"] },
  { stableKey: "romanian_deadlift", primary: ["hamstrings", "gluteus_maximus"], secondary: ["erector_spinae", "transversus_abdominis"] },
  { stableKey: "cable_leg_curl", primary: ["hamstrings"], secondary: ["calf_complex"] },
  { stableKey: "barbell_hip_thrust", primary: ["gluteus_maximus"], secondary: ["hamstrings"] },
  { stableKey: "cable_glute_kickback", primary: ["gluteus_maximus"] },
  { stableKey: "single_leg_standing_calf_raise", primary: ["calf_complex", "gastrocnemius_medial_head", "gastrocnemius_lateral_head"] },
  { stableKey: "seated_calf_raise", primary: ["calf_complex", "soleus"] },
  { stableKey: "cable_hip_adduction", primary: ["adductor_region"] },
  { stableKey: "cable_hip_abduction", primary: ["hip_abductor_region"] },
  { stableKey: "flat_dumbbell_bench_press", primary: ["pectoralis_major", "pectoralis_major_sternocostal_head"], secondary: ["deltoid_anterior", "triceps_brachii", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "dumbbell_front_raise_bilateral", primary: ["deltoid_anterior"], secondary: ["pectoralis_major_clavicular_head"] },
  { stableKey: "dumbbell_front_raise_alternating", primary: ["deltoid_anterior"], secondary: ["pectoralis_major_clavicular_head"] },
  { stableKey: "dumbbell_lateral_raise_bilateral", primary: ["deltoid_middle"], secondary: ["trapezius_upper", "rotator_cuff"] },
  { stableKey: "barbell_upright_row", primary: ["deltoid_middle", "trapezius_upper"], secondary: ["biceps_brachii", "rotator_cuff"] },
  { stableKey: "dumbbell_hammer_curl_bilateral", primary: ["brachialis", "biceps_brachii"], secondary: ["brachioradialis", "forearm_extensor_region"] },
  { stableKey: "dumbbell_hammer_curl_alternating", primary: ["brachialis", "biceps_brachii"], secondary: ["brachioradialis", "forearm_extensor_region"] },
  { stableKey: "dumbbell_supinated_curl_bilateral", primary: ["biceps_brachii"], secondary: ["brachialis", "brachioradialis", "forearm_extensor_region"] },
  { stableKey: "dumbbell_supinated_curl_alternating", primary: ["biceps_brachii"], secondary: ["brachialis", "brachioradialis", "forearm_extensor_region"] },
  { stableKey: "knee_push_up_floor", primary: ["pectoralis_major", "pectoralis_major_sternocostal_head"], secondary: ["triceps_brachii", "deltoid_anterior", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "knee_push_up_hands_bench", primary: ["pectoralis_major", "pectoralis_major_sternocostal_head"], secondary: ["triceps_brachii", "deltoid_anterior", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "incline_push_up_hands_bench", primary: ["pectoralis_major", "pectoralis_major_sternocostal_head"], secondary: ["triceps_brachii", "deltoid_anterior", "rotator_cuff", "serratus_anterior"] },
  { stableKey: "one_arm_dumbbell_row_bench_supported", primary: ["latissimus_dorsi", "trapezius_middle", "rhomboid_region"], secondary: ["biceps_brachii", "deltoid_posterior", "rotator_cuff", "forearm_extensor_region"] },
  { stableKey: "lying_single_arm_dumbbell_triceps_extension_flat", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "lying_two_hand_dumbbell_triceps_extension_flat", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_single_arm_dumbbell_triceps_extension_incline_30", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_two_hand_dumbbell_triceps_extension_incline_30", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_single_arm_dumbbell_triceps_extension_seated_90", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_two_hand_dumbbell_triceps_extension_seated_90", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "lying_ez_bar_triceps_extension_flat_0", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "lying_ez_bar_triceps_extension_incline_30", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_ez_bar_triceps_extension_seated_90", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "overhead_ez_bar_triceps_extension_seated_30", primary: ["triceps_brachii"], secondary: ["rotator_cuff"] },
  { stableKey: "chair_sit_to_stand", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["hamstrings", "calf_complex"] },
  { stableKey: "standing_hip_abduction_short_loop_band", primary: ["hip_abductor_region"], secondary: ["gluteus_maximus"] },
  { stableKey: "side_lying_hip_abduction_short_loop_band", primary: ["hip_abductor_region"], secondary: ["gluteus_maximus"] },
  { stableKey: "supported_shallow_reverse_lunge", primary: ["quadriceps_femoris", "gluteus_maximus"], secondary: ["hamstrings", "calf_complex"] },
  { stableKey: "seated_knee_extension_self_resisted_loop_band", primary: ["quadriceps_femoris"] },
  { stableKey: "supported_standing_calf_raise", primary: ["calf_complex", "gastrocnemius_medial_head", "gastrocnemius_lateral_head"], secondary: ["soleus"] },
] as const satisfies readonly MappingDefinition[];

const movementNotRecorded = Object.freeze([
  "Exact repetition technique, range of motion, and effort by individual muscle are not recorded.",
  "Targets are qualitative exercise associations; they do not represent a measured dose or muscle growth.",
]);

function freezeMapping(definition: MappingDefinition): ExerciseAnatomyMappingV3 {
  const identity = CANONICAL_EXERCISE_IDENTITIES.find(({ stableKey }) => stableKey === definition.stableKey);
  if (!identity) throw new Error(`Unknown canonical exercise ${definition.stableKey}`);
  const targets: ExerciseAnatomyMappingV3Target[] = [
    ...definition.primary.map((anatomyId) => ({ anatomyId, role: "primary-mover" as const, coverage: "partial" as const })),
    ...(definition.secondary ?? []).map((anatomyId) => ({ anatomyId, role: "secondary-mover" as const, coverage: "partial" as const })),
  ];
  return Object.freeze({
    mappingVersion: EXERCISE_ANATOMY_MAPPING_V3_VERSION,
    taxonomyVersion: EXERCISE_ANATOMY_TAXONOMY_V3_VERSION,
    stableKey: definition.stableKey,
    coverage: "partial",
    movementConvention: Object.freeze({ known: Object.freeze([identity.displayName]), notRecorded: movementNotRecorded }),
    targets: Object.freeze(targets.map((target) => Object.freeze(target))),
  });
}

const mutableRegistry = new Map(definitions.map((definition) => [definition.stableKey, freezeMapping(definition)] as const));
export const EXERCISE_ANATOMY_MAPPING_REGISTRY_V3: ReadonlyMap<CanonicalExerciseStableKey, ExerciseAnatomyMappingV3> = Object.freeze({
  get size() { return mutableRegistry.size; },
  get(key: CanonicalExerciseStableKey) { return mutableRegistry.get(key); },
  has(key: CanonicalExerciseStableKey) { return mutableRegistry.has(key); },
  entries() { return mutableRegistry.entries(); },
  keys() { return mutableRegistry.keys(); },
  values() { return mutableRegistry.values(); },
  forEach(callbackfn: (value: ExerciseAnatomyMappingV3, key: CanonicalExerciseStableKey, map: ReadonlyMap<CanonicalExerciseStableKey, ExerciseAnatomyMappingV3>) => void, thisArg?: unknown) {
    mutableRegistry.forEach((value, key) => callbackfn.call(thisArg, value, key, this));
  },
  [Symbol.iterator]() { return mutableRegistry[Symbol.iterator](); },
});

export function buildExerciseAnatomySnapshotV3(stableKey: string | null | undefined): ExerciseAnatomySnapshotV3 | null {
  if (!stableKey) return null;
  const mapping = EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.get(stableKey as CanonicalExerciseStableKey);
  if (!mapping) return null;
  return {
    contractVersion: EXERCISE_ANATOMY_SNAPSHOT_V3_CONTRACT,
    mappingVersion: mapping.mappingVersion,
    taxonomyVersion: mapping.taxonomyVersion,
    stableKey: mapping.stableKey,
    availability: "available",
    coverage: mapping.coverage,
    movementConvention: { known: [...mapping.movementConvention.known], notRecorded: [...mapping.movementConvention.notRecorded] },
    targets: mapping.targets.map((target) => ({ ...target })),
  };
}

const targetsAddedInV32: Partial<Record<CanonicalExerciseStableKey, readonly AnatomyIdV2[]>> = {
  incline_dumbbell_press_30deg: ["rotator_cuff", "serratus_anterior"],
  flat_dumbbell_fly: ["pectoralis_major_sternocostal_head", "rotator_cuff"],
  pushup_handles: ["rotator_cuff", "serratus_anterior"],
  seated_dumbbell_press: ["rotator_cuff", "serratus_anterior"],
  one_arm_lateral_raise: ["rotator_cuff"],
  one_arm_cable_triceps_extension: ["rotator_cuff"],
  overhead_single_arm_cable_triceps_extension_seated_90: ["rotator_cuff"],
  one_arm_cable_lateral_raise: ["rotator_cuff"],
  bent_over_one_arm_dumbbell_triceps_extension: ["rotator_cuff"],
  one_arm_seated_cable_row: ["rotator_cuff", "forearm_extensor_region"],
  pull_up: ["rotator_cuff", "forearm_extensor_region"],
  band_assisted_pull_up: ["rotator_cuff", "forearm_extensor_region"],
  one_arm_concentration_curl: ["forearm_extensor_region"],
  incline_seated_rotating_dumbbell_curl: ["forearm_extensor_region"],
  bulgarian_split_squat: ["transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"],
  forward_dumbbell_lunge: ["transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"],
  goblet_squat: ["transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment"],
  dumbbell_crunch: ["transversus_abdominis"],
  dumbbell_russian_twist: ["transversus_abdominis"],
  front_foot_elevated_split_squat: ["transversus_abdominis", "anterior_lower_leg_compartment", "lateral_lower_leg_compartment", "tibialis_anterior", "fibularis_longus"],
  romanian_deadlift: ["transversus_abdominis"],
  single_leg_standing_calf_raise: ["gastrocnemius_medial_head", "gastrocnemius_lateral_head"],
  seated_calf_raise: ["soleus"],
  cable_hip_abduction: ["hip_abductor_region"],
  flat_dumbbell_bench_press: ["pectoralis_major_sternocostal_head", "rotator_cuff", "serratus_anterior"],
  dumbbell_lateral_raise_bilateral: ["rotator_cuff"],
  barbell_upright_row: ["rotator_cuff"],
  dumbbell_hammer_curl_bilateral: ["forearm_extensor_region"],
  dumbbell_hammer_curl_alternating: ["forearm_extensor_region"],
  dumbbell_supinated_curl_bilateral: ["forearm_extensor_region"],
  dumbbell_supinated_curl_alternating: ["forearm_extensor_region"],
  knee_push_up_floor: ["pectoralis_major_sternocostal_head", "rotator_cuff", "serratus_anterior"],
  knee_push_up_hands_bench: ["pectoralis_major_sternocostal_head", "rotator_cuff", "serratus_anterior"],
  incline_push_up_hands_bench: ["pectoralis_major_sternocostal_head", "rotator_cuff", "serratus_anterior"],
  one_arm_dumbbell_row_bench_supported: ["rotator_cuff", "forearm_extensor_region"],
  lying_single_arm_dumbbell_triceps_extension_flat: ["rotator_cuff"],
  lying_two_hand_dumbbell_triceps_extension_flat: ["rotator_cuff"],
  overhead_single_arm_dumbbell_triceps_extension_incline_30: ["rotator_cuff"],
  overhead_two_hand_dumbbell_triceps_extension_incline_30: ["rotator_cuff"],
  overhead_single_arm_dumbbell_triceps_extension_seated_90: ["rotator_cuff"],
  overhead_two_hand_dumbbell_triceps_extension_seated_90: ["rotator_cuff"],
  lying_ez_bar_triceps_extension_flat_0: ["rotator_cuff"],
  lying_ez_bar_triceps_extension_incline_30: ["rotator_cuff"],
  overhead_ez_bar_triceps_extension_seated_90: ["rotator_cuff"],
  overhead_ez_bar_triceps_extension_seated_30: ["rotator_cuff"],
};

const previousTargetsV31Overrides: Partial<Record<CanonicalExerciseStableKey, readonly ExerciseAnatomyMappingV3Target[]>> = {
  cable_hip_abduction: [
    { anatomyId: "gluteus_medius", role: "primary-mover", coverage: "partial" },
    { anatomyId: "gluteus_minimus", role: "primary-mover", coverage: "partial" },
    { anatomyId: "tensor_fasciae_latae", role: "primary-mover", coverage: "partial" },
  ],
};

function buildPreviousExerciseAnatomySnapshotV3(stableKey: string, version: typeof EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION | typeof EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION): ExerciseAnatomySnapshotV3 | null {
  const current = buildExerciseAnatomySnapshotV3(stableKey);
  if (!current) return null;
  const targets = previousTargetsV31Overrides[current.stableKey]
    ?? current.targets.filter((target) => !targetsAddedInV32[current.stableKey]?.includes(target.anatomyId));
  const versionOneTargets = version === EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION && (stableKey === "pull_up" || stableKey === "band_assisted_pull_up")
    ? [
        { anatomyId: "latissimus_dorsi", role: "primary-mover" as const, coverage: "partial" as const },
        { anatomyId: "trapezius_middle", role: "primary-mover" as const, coverage: "partial" as const },
        ...["biceps_brachii", "brachialis", "brachioradialis", "forearm_flexor_region"].map((anatomyId) => ({
          anatomyId,
          role: "secondary-mover" as const,
          coverage: "partial" as const,
        })),
      ]
      : targets;
  return {
    ...current,
    mappingVersion: version,
    targets: versionOneTargets,
  };
}

export function parseExerciseAnatomySnapshotV3(value: unknown): ExerciseAnatomySnapshotV3 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const expected = raw.mappingVersion === EXERCISE_ANATOMY_MAPPING_V3_INTERMEDIATE_VERSION || raw.mappingVersion === EXERCISE_ANATOMY_MAPPING_V3_PREVIOUS_VERSION
    ? (typeof raw.stableKey === "string" ? buildPreviousExerciseAnatomySnapshotV3(raw.stableKey, raw.mappingVersion) : null)
    : (raw.mappingVersion === EXERCISE_ANATOMY_MAPPING_V3_VERSION && typeof raw.stableKey === "string"
      ? buildExerciseAnatomySnapshotV3(raw.stableKey)
      : null);
  if (raw.contractVersion !== EXERCISE_ANATOMY_SNAPSHOT_V3_CONTRACT
    || !expected
    || raw.mappingVersion !== expected.mappingVersion
    || raw.taxonomyVersion !== EXERCISE_ANATOMY_TAXONOMY_V3_VERSION
    || raw.availability !== "available"
    || raw.coverage !== "partial"
    || typeof raw.stableKey !== "string") return null;
  const movement = raw.movementConvention && typeof raw.movementConvention === "object" && !Array.isArray(raw.movementConvention)
    ? raw.movementConvention as Record<string, unknown>
    : null;
  const targets = Array.isArray(raw.targets) ? raw.targets : null;
  if (!movement || JSON.stringify(movement.known) !== JSON.stringify(expected.movementConvention.known)
    || JSON.stringify(movement.notRecorded) !== JSON.stringify(expected.movementConvention.notRecorded)
    || !targets || targets.length !== expected.targets.length
    || !targets.every((entry, index) => {
      const target = entry && typeof entry === "object" && !Array.isArray(entry) ? entry as Record<string, unknown> : null;
      const wanted = expected.targets[index];
      return target?.anatomyId === wanted?.anatomyId
        && target?.role === wanted?.role
        && target?.coverage === wanted?.coverage;
    })) return null;
  return expected;
}

export function validateExerciseAnatomyMappingRegistryV3(): string[] {
  const errors: string[] = [];
  const expected = new Set<string>(CANONICAL_EXERCISE_IDENTITIES.map(({ stableKey }) => stableKey));
  for (const [stableKey, mapping] of EXERCISE_ANATOMY_MAPPING_REGISTRY_V3) {
    if (!expected.has(stableKey)) errors.push(`non-canonical exercise mapping ${stableKey}`);
    if (mapping.stableKey !== stableKey) errors.push(`mapping key mismatch ${stableKey}`);
    if (!mapping.targets.some(({ role }) => role === "primary-mover")) errors.push(`missing primary target ${stableKey}`);
    if (mapping.targets.length === 0) errors.push(`missing anatomy targets ${stableKey}`);
    const seen = new Set<string>();
    for (const target of mapping.targets) {
      if (seen.has(target.anatomyId)) errors.push(`duplicate target ${target.anatomyId} in ${stableKey}`);
      seen.add(target.anatomyId);
    }
  }
  for (const stableKey of expected) if (!EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.has(stableKey as CanonicalExerciseStableKey)) errors.push(`missing exercise mapping ${stableKey}`);
  for (const stableKey of EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.keys()) if (!expected.has(stableKey)) errors.push(`unexpected exercise mapping ${stableKey}`);
  if (EXERCISE_ANATOMY_MAPPING_REGISTRY_V3.size !== expected.size) errors.push("mapping count does not match the canonical catalog");
  return errors;
}
