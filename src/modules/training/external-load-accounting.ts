import type { CanonicalExerciseStableKey } from "./canonical-exercise-identity";
import { CANONICAL_EXERCISE_IDENTITIES } from "./canonical-exercise-identity";

/**
 * Versioned ordinary external-load accounting for diary tonnage.
 * Scientific dose does not use these factors.
 */
export const EXTERNAL_LOAD_ACCOUNTING_V1_VERSION =
  "bodycast-external-load-accounting-v1" as const;

export type ExternalLoadAccountingV1 =
  | {
      entryBasis: "per-implement";
      setExecution: "bilateral-simultaneous";
      ordinaryTonnageFactor: 2;
    }
  | {
      entryBasis: "per-side";
      setExecution: "unilateral-both-sides";
      ordinaryTonnageFactor: 2;
    }
  | {
      entryBasis: "per-implement";
      setExecution: "unilateral-pair-both-sides";
      ordinaryTonnageFactor: 4;
    }
  | {
      entryBasis: "total-external-load";
      setExecution: "single-total-load";
      ordinaryTonnageFactor: 1;
    }
  | {
      entryBasis: "not-applicable";
      setExecution: "n/a";
      ordinaryTonnageFactor: null;
    };

type RegistryEntry = {
  stableKey: CanonicalExerciseStableKey;
  accounting: ExternalLoadAccountingV1;
};

const bilateralPerImplement: ExternalLoadAccountingV1 = {
  entryBasis: "per-implement",
  setExecution: "bilateral-simultaneous",
  ordinaryTonnageFactor: 2,
};

const unilateralBothSides: ExternalLoadAccountingV1 = {
  entryBasis: "per-side",
  setExecution: "unilateral-both-sides",
  ordinaryTonnageFactor: 2,
};

const unilateralDumbbellPairBothSides: ExternalLoadAccountingV1 = {
  entryBasis: "per-implement",
  setExecution: "unilateral-pair-both-sides",
  ordinaryTonnageFactor: 4,
};

const notApplicable: ExternalLoadAccountingV1 = {
  entryBasis: "not-applicable",
  setExecution: "n/a",
  ordinaryTonnageFactor: null,
};

/**
 * Registry keyed ONLY by stableKey. Display names / SERIAL ids must never resolve this.
 */
const REGISTRY_ENTRIES: readonly RegistryEntry[] = [
  { stableKey: "incline_dumbbell_press_30deg", accounting: bilateralPerImplement },
  { stableKey: "flat_dumbbell_fly", accounting: bilateralPerImplement },
  { stableKey: "pushup_handles", accounting: notApplicable },
  { stableKey: "seated_dumbbell_press", accounting: bilateralPerImplement },
  { stableKey: "one_arm_lateral_raise", accounting: unilateralBothSides },
  { stableKey: "one_arm_cable_triceps_extension", accounting: unilateralBothSides },
  { stableKey: "overhead_single_arm_cable_triceps_extension_seated_90", accounting: unilateralBothSides },
  { stableKey: "one_arm_cable_lateral_raise", accounting: unilateralBothSides },
  { stableKey: "bent_over_one_arm_dumbbell_triceps_extension", accounting: unilateralBothSides },
  { stableKey: "one_arm_seated_cable_row", accounting: unilateralBothSides },
  { stableKey: "pull_up", accounting: notApplicable },
  { stableKey: "hyperextension", accounting: notApplicable },
  { stableKey: "one_arm_concentration_curl", accounting: unilateralBothSides },
  { stableKey: "incline_seated_rotating_dumbbell_curl", accounting: bilateralPerImplement },
  { stableKey: "supported_dumbbell_wrist_curl", accounting: unilateralBothSides },
  { stableKey: "barbell_wrist_curl", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "band_assisted_pull_up", accounting: notApplicable },
  { stableKey: "bulgarian_split_squat", accounting: unilateralDumbbellPairBothSides },
  { stableKey: "forward_dumbbell_lunge", accounting: unilateralDumbbellPairBothSides },
  { stableKey: "goblet_squat", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "dumbbell_crunch", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "dumbbell_russian_twist", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "front_foot_elevated_split_squat", accounting: unilateralDumbbellPairBothSides },
  { stableKey: "romanian_deadlift", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "cable_leg_curl", accounting: unilateralBothSides },
  { stableKey: "barbell_hip_thrust", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "cable_glute_kickback", accounting: unilateralBothSides },
  { stableKey: "single_leg_standing_calf_raise", accounting: unilateralBothSides },
  { stableKey: "seated_calf_raise", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "cable_hip_adduction", accounting: unilateralBothSides },
  { stableKey: "cable_hip_abduction", accounting: unilateralBothSides },
  { stableKey: "flat_dumbbell_bench_press", accounting: bilateralPerImplement },
  { stableKey: "dumbbell_front_raise_bilateral", accounting: bilateralPerImplement },
  { stableKey: "dumbbell_front_raise_alternating", accounting: unilateralBothSides },
  { stableKey: "dumbbell_lateral_raise_bilateral", accounting: bilateralPerImplement },
  { stableKey: "barbell_upright_row", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "dumbbell_hammer_curl_bilateral", accounting: bilateralPerImplement },
  { stableKey: "dumbbell_hammer_curl_alternating", accounting: unilateralBothSides },
  { stableKey: "dumbbell_supinated_curl_bilateral", accounting: bilateralPerImplement },
  { stableKey: "dumbbell_supinated_curl_alternating", accounting: unilateralBothSides },
  { stableKey: "knee_push_up_floor", accounting: notApplicable },
  { stableKey: "knee_push_up_hands_bench", accounting: notApplicable },
  { stableKey: "incline_push_up_hands_bench", accounting: notApplicable },
  { stableKey: "one_arm_dumbbell_row_bench_supported", accounting: unilateralBothSides },
  { stableKey: "lying_single_arm_dumbbell_triceps_extension_flat", accounting: unilateralBothSides },
  { stableKey: "lying_two_hand_dumbbell_triceps_extension_flat", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "overhead_single_arm_dumbbell_triceps_extension_incline_30", accounting: unilateralBothSides },
  { stableKey: "overhead_two_hand_dumbbell_triceps_extension_incline_30", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "overhead_single_arm_dumbbell_triceps_extension_seated_90", accounting: unilateralBothSides },
  { stableKey: "overhead_two_hand_dumbbell_triceps_extension_seated_90", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "lying_ez_bar_triceps_extension_flat_0", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "lying_ez_bar_triceps_extension_incline_30", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "overhead_ez_bar_triceps_extension_seated_90", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "overhead_ez_bar_triceps_extension_seated_30", accounting: { entryBasis: "total-external-load", setExecution: "single-total-load", ordinaryTonnageFactor: 1 } },
  { stableKey: "chair_sit_to_stand", accounting: notApplicable },
  { stableKey: "standing_hip_abduction_short_loop_band", accounting: notApplicable },
  { stableKey: "side_lying_hip_abduction_short_loop_band", accounting: notApplicable },
  { stableKey: "supported_shallow_reverse_lunge", accounting: notApplicable },
  { stableKey: "seated_knee_extension_self_resisted_loop_band", accounting: notApplicable },
  { stableKey: "supported_standing_calf_raise", accounting: notApplicable },
] as const;

export const EXTERNAL_LOAD_ACCOUNTING_REGISTRY_V1: ReadonlyMap<
  CanonicalExerciseStableKey,
  ExternalLoadAccountingV1
> = new Map(
  REGISTRY_ENTRIES.map((entry) => [entry.stableKey, entry.accounting] as const),
);

export function lookupExternalLoadAccountingV1(
  stableKey: string | null | undefined,
): ExternalLoadAccountingV1 | null {
  if (stableKey == null || stableKey === "") return null;
  return EXTERNAL_LOAD_ACCOUNTING_REGISTRY_V1.get(stableKey as CanonicalExerciseStableKey) ?? null;
}

export function ordinaryTonnageFactorForStableKey(
  stableKey: string | null | undefined,
): number | null {
  const accounting = lookupExternalLoadAccountingV1(stableKey);
  if (!accounting) return null;
  return accounting.ordinaryTonnageFactor;
}

export function approvedExternalLoadAccountingCoverageV1(): {
  expected: number;
  mapped: number;
  missingStableKeys: CanonicalExerciseStableKey[];
} {
  const missingStableKeys = CANONICAL_EXERCISE_IDENTITIES
    .map((exercise) => exercise.stableKey)
    .filter((stableKey) => !EXTERNAL_LOAD_ACCOUNTING_REGISTRY_V1.has(stableKey));
  return {
    expected: CANONICAL_EXERCISE_IDENTITIES.length,
    mapped: EXTERNAL_LOAD_ACCOUNTING_REGISTRY_V1.size,
    missingStableKeys,
  };
}

/** UI weight-entry wording derived from load-accounting semantics (not display names). */
export function externalWeightEntryLabel(
  stableKey: string | null | undefined,
  uk: boolean,
): string {
  const accounting = lookupExternalLoadAccountingV1(stableKey);
  if (accounting?.entryBasis === "per-implement") {
    return uk ? "Вага на гантелю, кг" : "Weight per dumbbell, kg";
  }
  if (accounting?.entryBasis === "per-side") {
    return uk ? "Вага на сторону, кг" : "Weight per side, kg";
  }
  if (accounting?.entryBasis === "total-external-load") {
    return uk ? "Загальна зовнішня вага, кг" : "Total external weight, kg";
  }
  return uk ? "Вага, кг" : "Weight, kg";
}
