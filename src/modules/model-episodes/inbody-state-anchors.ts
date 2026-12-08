import type { NoisyBodyCompositionReference } from "@/model/body-composition/noisy-reference";
import type { InBodyStateAnchor } from "./episode-calculation";

/**
 * Maps dated InBody references to model anchors. Fat is the direct report value
 * (or the device percentage times weight, never a scale percentage); ECW is used
 * only when the report carries it.
 */
export function inBodyStateAnchorsFromReferences(
  references: readonly NoisyBodyCompositionReference[],
): InBodyStateAnchor[] {
  return references.map((reference) => ({
    measurementId: reference.measurementId,
    measuredOn: reference.measuredOn,
    deviceModel: reference.deviceModel,
    weightKg: reference.weightKg,
    fatMassKg: reference.derived.fatMassKg,
    extracellularWaterL: reference.reportData?.water?.extracellularWaterL ?? null,
  }));
}
