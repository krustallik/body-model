import type { BodyMapGroupIdV2 } from "@/modules/training/body-map-catalog-v2";
import type { CanonicalExerciseStableKey } from "@/modules/training/canonical-exercise-identity";
import {
  catalogLoadConfigV2ForStableKey,
  LEGACY_LOAD_CONFIGS_V1,
  loadConfigV1Schema,
  normalizeSetExecutionOverride,
  type LoadConfigV1,
} from "@/modules/training/load-accounting-v1";
import {
  recommendedResistanceTypeForCatalogStableKey,
  RESISTANCE,
} from "@/modules/training/training.constants";

export const BODY_MAP_COARSE_GROUPS_V2 = Object.freeze([
  { id: "chest", v2GroupIds: ["chest"], labelUk: "Груди", labelEn: "Chest" },
  { id: "shoulders", v2GroupIds: ["deltoids", "rotator_cuff"], labelUk: "Плечі", labelEn: "Shoulders" },
  { id: "back", v2GroupIds: ["back"], labelUk: "Спина", labelEn: "Back" },
  { id: "lower_back", v2GroupIds: ["spinal_extensors"], labelUk: "Поперек", labelEn: "Lower back" },
  { id: "biceps", v2GroupIds: ["biceps"], labelUk: "Біцепс", labelEn: "Biceps" },
  { id: "triceps", v2GroupIds: ["triceps"], labelUk: "Трицепс", labelEn: "Triceps" },
  { id: "forearms", v2GroupIds: ["forearms"], labelUk: "Передпліччя", labelEn: "Forearms" },
  { id: "abs", v2GroupIds: ["core", "serratus_anterior"], labelUk: "Прес", labelEn: "Abs" },
  { id: "glutes", v2GroupIds: ["gluteals", "hip_abductors", "hip_extensors"], labelUk: "Сідниці", labelEn: "Glutes" },
  { id: "quadriceps", v2GroupIds: ["quadriceps", "hip_flexors", "hip_adductors"], labelUk: "Квадрицепси", labelEn: "Quadriceps" },
  { id: "hamstrings", v2GroupIds: ["hamstrings"], labelUk: "Задня поверхня стегна", labelEn: "Hamstrings" },
  { id: "calves", v2GroupIds: ["calves", "anterior_lower_leg", "lateral_lower_leg"], labelUk: "Литки", labelEn: "Calves" },
] as const satisfies readonly {
  id: string;
  v2GroupIds: readonly BodyMapGroupIdV2[];
  labelUk: string;
  labelEn: string;
}[]);

export type BodyMapCoarseGroupIdV2 = (typeof BODY_MAP_COARSE_GROUPS_V2)[number]["id"];
export type BodyMapCoarseGroupDefinitionV2 = (typeof BODY_MAP_COARSE_GROUPS_V2)[number];

/**
 * Secondary-only stabilizer V2 groups remain selectable on the 3D body (mapping
 * to their parent coarse group), but do not pull unrelated isolation exercises
 * (e.g. triceps extensions via rotator_cuff, bench press via serratus_anterior)
 * into that coarse group's exercise list.
 */
export const SECONDARY_STABILIZER_ONLY_V2_GROUPS = new Set<BodyMapGroupIdV2>([
  "rotator_cuff",
  "serratus_anterior",
  "anterior_lower_leg",
  "lateral_lower_leg",
]);

/**
 * Biomechanical bodyweight share moved in partial-bodyweight push-up variants
 * (used only for user-facing BodyMap v2 effective load / tonnage charts; never
 * alters frozen scientific load-accounting contracts).
 */
const BODYWEIGHT_FRACTION_V2: Readonly<Partial<Record<CanonicalExerciseStableKey, number>>> = Object.freeze({
  pushup_handles: 0.65,
  incline_push_up_hands_bench: 0.55,
  knee_push_up_floor: 0.5,
  knee_push_up_hands_bench: 0.4,
});

const COARSE_BY_V2_GROUP = new Map<BodyMapGroupIdV2, BodyMapCoarseGroupDefinitionV2>();
const COARSE_BY_ID = new Map<BodyMapCoarseGroupIdV2, BodyMapCoarseGroupDefinitionV2>();
for (const def of BODY_MAP_COARSE_GROUPS_V2) {
  COARSE_BY_ID.set(def.id, def);
  for (const v2Id of def.v2GroupIds) COARSE_BY_V2_GROUP.set(v2Id, def);
}

export function coarseGroupForV2GroupId(groupId: BodyMapGroupIdV2): BodyMapCoarseGroupDefinitionV2 {
  return COARSE_BY_V2_GROUP.get(groupId) ?? BODY_MAP_COARSE_GROUPS_V2[0];
}

export function coarseGroupById(id: BodyMapCoarseGroupIdV2): BodyMapCoarseGroupDefinitionV2 {
  return COARSE_BY_ID.get(id) ?? BODY_MAP_COARSE_GROUPS_V2[0];
}

export function v2GroupIdsForCoarseGroup(id: BodyMapCoarseGroupIdV2): readonly BodyMapGroupIdV2[] {
  return coarseGroupById(id).v2GroupIds;
}

export function primaryV2GroupIdForCoarseGroup(id: BodyMapCoarseGroupIdV2): BodyMapGroupIdV2 {
  return coarseGroupById(id).v2GroupIds[0];
}

export type BodyMapBodyweightSampleV2 = {
  date: string;
  weightKg: number;
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function resolveBodyweightForDateV2(
  sortedSamples: readonly BodyMapBodyweightSampleV2[],
  sessionDate: string,
): number | null {
  if (sortedSamples.length === 0) return null;
  let latestOnOrBefore: number | null = null;
  for (const sample of sortedSamples) {
    if (sample.date <= sessionDate) {
      latestOnOrBefore = sample.weightKg;
    } else {
      break;
    }
  }
  if (latestOnOrBefore !== null) return latestOnOrBefore;
  return sortedSamples[0]!.weightKg;
}

function resolveExerciseLoadConfig(
  stableKey: string | null,
  resistanceType: string,
  configSnapshot: unknown,
): LoadConfigV1 | null {
  if (configSnapshot != null) {
    const parsed = loadConfigV1Schema.safeParse(configSnapshot);
    if (parsed.success) return parsed.data;
  }
  if (!stableKey) return null;
  const recommended = recommendedResistanceTypeForCatalogStableKey(stableKey);
  if (resistanceType === RESISTANCE.BODYWEIGHT || resistanceType === RESISTANCE.ASSISTANCE
      || recommended === RESISTANCE.BODYWEIGHT || recommended === RESISTANCE.ASSISTANCE) {
    const v2 = catalogLoadConfigV2ForStableKey(stableKey);
    if (v2) return v2;
  }
  return LEGACY_LOAD_CONFIGS_V1[stableKey as CanonicalExerciseStableKey] ?? null;
}

export function computeEffectiveSetLoadV2(input: {
  stableKey: string | null;
  resistanceType: string;
  configSnapshot?: unknown;
  bodyweightKg: number | null;
  set: {
    reps: number;
    weightKg: number | null;
    bandNominalResistanceKg: number | null;
    loadAccountingOverride?: unknown;
  };
}): {
  weightKg: number | null;
  tonnageKg: number | null;
  displayReps: number;
  tonnageReps: number;
} {
  const { stableKey, resistanceType, bodyweightKg, set } = input;
  const config = resolveExerciseLoadConfig(stableKey, resistanceType, input.configSnapshot);
  const override = normalizeSetExecutionOverride(set.loadAccountingOverride);

  const recommended = stableKey ? recommendedResistanceTypeForCatalogStableKey(stableKey) : null;
  const effectiveCategory = resistanceType === RESISTANCE.ASSISTANCE || recommended === RESISTANCE.ASSISTANCE
    ? RESISTANCE.ASSISTANCE
    : resistanceType === RESISTANCE.BODYWEIGHT
      || (resistanceType === RESISTANCE.EXTERNAL_WEIGHT && recommended === RESISTANCE.BODYWEIGHT)
      ? RESISTANCE.BODYWEIGHT
      : resistanceType === RESISTANCE.RESISTANCE_BAND
        ? RESISTANCE.RESISTANCE_BAND
        : RESISTANCE.EXTERNAL_WEIGHT;

  const repsMeaning = override?.repsMeaning ?? config?.repsMeaning ?? "per-movement";
  const loadedSides = override?.loadedSides ?? config?.loadedSides ?? 1;
  const displayReps = override?.reps ? override.reps.left + override.reps.right : set.reps;
  const tonnageReps = override?.reps
    ? override.reps.left + override.reps.right
    : repsMeaning === "per-side"
      ? set.reps * loadedSides
      : set.reps;

  if (effectiveCategory === RESISTANCE.ASSISTANCE) {
    const assistanceKg = override?.assistanceLoadKg ?? 0;
    if (bodyweightKg === null || !Number.isFinite(bodyweightKg) || bodyweightKg <= 0) {
      return { weightKg: null, tonnageKg: null, displayReps, tonnageReps };
    }
    const effectiveWeight = Math.max(0, round1(bodyweightKg - assistanceKg));
    return {
      weightKg: effectiveWeight,
      tonnageKg: round1(effectiveWeight * tonnageReps),
      displayReps,
      tonnageReps,
    };
  }

  if (effectiveCategory === RESISTANCE.BODYWEIGHT) {
    const legacyConfig = stableKey
      ? LEGACY_LOAD_CONFIGS_V1[stableKey as CanonicalExerciseStableKey] ?? null
      : null;
    let additionalKg = 0;
    let hasExplicitAdditional = false;
    if (override?.additionalLoadKg !== undefined && Number.isFinite(override.additionalLoadKg) && override.additionalLoadKg >= 0) {
      additionalKg = override.additionalLoadKg;
      hasExplicitAdditional = true;
    } else if (resistanceType === RESISTANCE.EXTERNAL_WEIGHT
        && set.weightKg !== null && Number.isFinite(set.weightKg) && set.weightKg >= 0) {
      const legacyPairMultiplier = legacyConfig?.accountingKind === "external-per-implement-pair-per-side" ? 2 : 1;
      additionalKg = set.weightKg * legacyPairMultiplier;
      hasExplicitAdditional = true;
    }

    const fraction = (stableKey ? BODYWEIGHT_FRACTION_V2[stableKey as CanonicalExerciseStableKey] : undefined)
      ?? (config?.resistanceType === "bodyweight" ? config.bodyweightFraction : undefined)
      ?? 1;

    if (bodyweightKg !== null && Number.isFinite(bodyweightKg) && bodyweightKg > 0) {
      const effectiveWeight = round1(bodyweightKg * fraction + additionalKg);
      return {
        weightKg: effectiveWeight,
        tonnageKg: round1(effectiveWeight * tonnageReps),
        displayReps,
        tonnageReps,
      };
    }
    if (hasExplicitAdditional) {
      const fallbackWeight = round1(additionalKg);
      return {
        weightKg: fallbackWeight,
        tonnageKg: round1(fallbackWeight * tonnageReps),
        displayReps,
        tonnageReps,
      };
    }
    return { weightKg: null, tonnageKg: null, displayReps, tonnageReps };
  }

  if (effectiveCategory === RESISTANCE.RESISTANCE_BAND) {
    const raw = set.bandNominalResistanceKg !== null
      && Number.isFinite(set.bandNominalResistanceKg)
      && set.bandNominalResistanceKg >= 0
      ? round1(set.bandNominalResistanceKg)
      : null;
    return {
      weightKg: raw,
      tonnageKg: raw !== null ? round1(raw * tonnageReps) : null,
      displayReps,
      tonnageReps,
    };
  }

  const raw = set.weightKg !== null && Number.isFinite(set.weightKg) && set.weightKg >= 0
    ? round1(set.weightKg)
    : null;
  if (raw === null) {
    return { weightKg: null, tonnageKg: null, displayReps, tonnageReps };
  }

  let implementMultiplier = 1;
  if (config?.resistanceType === "external") {
    const effectiveLoadInput = override?.loadInput ?? config.loadInput;
    if (effectiveLoadInput === "complete-setup-kg") {
      implementMultiplier = 1;
    } else if (repsMeaning === "per-movement" && "implementsPerMovement" in config) {
      implementMultiplier = override?.implementsPerMovement ?? config.implementsPerMovement;
    } else if (config.accountingKind === "external-per-implement-pair-per-side") {
      implementMultiplier = override?.inventoryCount ?? config.inventoryCount;
    }
  }

  return {
    weightKg: raw,
    tonnageKg: round1(raw * tonnageReps * implementMultiplier),
    displayReps,
    tonnageReps,
  };
}
