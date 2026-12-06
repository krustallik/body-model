import { isCalendarDate } from "@/modules/days/day.schema";
import type { NoisyBodyCompositionReference } from "@/model/body-composition/noisy-reference";
import type {
  BodyCompositionReferenceMeasurementDto,
} from "./reference-measurement.schema";

/**
 * Adapts the measured pair without treating it as a daily observation or
 * applying a device correction. Derived compartments have no inferred
 * uncertainty; consumers must not assume independent component errors.
 */
export function toNoisyBodyCompositionReference(
  measurement: BodyCompositionReferenceMeasurementDto,
): NoisyBodyCompositionReference {
  const fatMassKg = measurement.reportData?.bodyComposition?.fatMassKg
    ?? measurement.weightKg * measurement.bodyFatPercent / 100;
  return {
    measurementId: measurement.id,
    enteredAt: measurement.enteredAt,
    schemaVersion: measurement.schemaVersion,
    measuredOn: measurement.measuredOn,
    source: measurement.source,
    deviceModel: measurement.deviceModel,
    protocolNotes: measurement.protocolNotes,
    weightKg: measurement.weightKg,
    bodyFatPercent: measurement.bodyFatPercent,
    reportData: measurement.reportData ?? null,
    uncertainty: {
      basis: measurement.uncertaintyBasis,
      weightStandardDeviationKg: measurement.weightUncertaintyKg,
      bodyFatStandardDeviationPercentagePoints: measurement.bodyFatUncertaintyPercentagePoints,
    },
    derived: {
      fatMassKg,
      fatFreeMassKg: measurement.weightKg - fatMassKg,
    },
  };
}

/**
 * Keeps references causal for a previously materialized snapshot. Both the
 * measured date and the entry instant must be visible to that snapshot.
 */
export function bodyCompositionReferencesAsOf(
  measurements: readonly BodyCompositionReferenceMeasurementDto[],
  cutoff: { measuredOnThrough: string; enteredBefore: string },
): NoisyBodyCompositionReference[] {
  if (!isCalendarDate(cutoff.measuredOnThrough)) {
    throw new TypeError("measuredOnThrough must be a real YYYY-MM-DD calendar date");
  }
  const enteredBefore = Date.parse(cutoff.enteredBefore);
  if (!Number.isFinite(enteredBefore)) throw new TypeError("enteredBefore must be a valid timestamp");
  return measurements
    .filter((measurement) => measurement.measuredOn <= cutoff.measuredOnThrough
      && Date.parse(measurement.enteredAt) < enteredBefore)
    .sort((left, right) => left.measuredOn.localeCompare(right.measuredOn)
      || left.enteredAt.localeCompare(right.enteredAt)
      || left.id - right.id)
    .map(toNoisyBodyCompositionReference);
}
