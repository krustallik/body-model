/** Increment only when persisted scientific state semantics change. */
export const CURRENT_MODEL_VERSION = "bodycast-physiology-v8" as const;

/** The version whose active episodes are carried over to v8 in place at their next recalculation. */
export const PREVIOUS_MODEL_VERSION = "bodycast-physiology-v7" as const;

/** Last physiology version before Garmin workout-aware activity accounting. */
export const LEGACY_PHYSIOLOGY_V5 = "bodycast-physiology-v5" as const;

const SELECTION_V1_SUFFIX = "+selection-v1";

function physiologyMajor(modelVersion: string): number | null {
  const match = /^bodycast-physiology-v(\d+)(?:\+selection-v1)?$/.exec(modelVersion);
  return match ? Number(match[1]) : null;
}

function majorAtLeast(modelVersion: string, minimum: number): boolean {
  const major = physiologyMajor(modelVersion);
  return major !== null && major >= minimum;
}

export function usesSelectionV1(modelVersion: string | undefined): boolean {
  if (modelVersion === undefined) return false;
  return modelVersion.endsWith(SELECTION_V1_SUFFIX) && physiologyMajor(modelVersion) !== null;
}

export function usesWorkoutAwareActivity(modelVersion: string): boolean {
  return majorAtLeast(modelVersion, 6);
}

/** Stepper HR-aware energy has its own persisted semantic version from v7. */
export function usesBodyCastStepperEnergy(modelVersion: string): boolean {
  return majorAtLeast(modelVersion, 7);
}

/** From v8 an unrecorded stretch of up to a month is filled and fitted to the scale. */
export function usesLongGapBridge(modelVersion: string): boolean {
  return majorAtLeast(modelVersion, 8);
}

/** From v8 brisk walking starts at 4.5 km/h (Compendium 2024). */
export function usesWalkingBandsV2(modelVersion: string): boolean {
  return majorAtLeast(modelVersion, 8);
}
