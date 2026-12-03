import { z } from "zod";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { CalendarDateSchema } from "@/modules/days/day.schema";

export const BODY_COMPOSITION_REFERENCE_SOURCE = "INBODY" as const;
export const BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION = 1 as const;

export const BODY_COMPOSITION_UNCERTAINTY_BASES = [
  "device-reported",
  "published-study",
  "operator-estimate",
] as const;

const measuredValue = (maximum: number) => z.number().finite().positive().max(maximum)
  .refine((value) => Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7,
    "measurement values may have at most three decimal places");

/**
 * Uncertainty values are required marginal standard deviations (1 SD), not
 * confidence intervals. No device-independent default is applied.
 */
export const BodyCompositionReferenceMeasurementInputSchema = z.object({
  measuredOn: CalendarDateSchema,
  source: z.literal(BODY_COMPOSITION_REFERENCE_SOURCE),
  deviceModel: z.string().trim().min(1).max(80).transform((value) => value.replace(/\s+/g, " ")),
  protocolNotes: z.string().trim().max(500).nullable().optional().transform((value) => value || null),
  weightKg: measuredValue(MODEL_INPUT_LIMITS.weightKg.maximumInclusive),
  bodyFatPercent: z.number().finite().min(0).max(100)
    .refine((value) => Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7,
      "measurement values may have at most three decimal places"),
  weightUncertaintyKg: measuredValue(MODEL_INPUT_LIMITS.weightKg.maximumInclusive),
  bodyFatUncertaintyPercentagePoints: measuredValue(100),
  uncertaintyBasis: z.enum(BODY_COMPOSITION_UNCERTAINTY_BASES),
}).strict();

export type BodyCompositionReferenceMeasurementInput =
  z.infer<typeof BodyCompositionReferenceMeasurementInputSchema>;

export type BodyCompositionReferenceMeasurementDto = BodyCompositionReferenceMeasurementInput & {
  id: number;
  enteredAt: string;
  schemaVersion: typeof BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION;
};

/** A distinct noisy reference, never an authoritative daily observation. */
export type NoisyBodyCompositionReference = {
  measurementId: number;
  enteredAt: string;
  schemaVersion: typeof BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION;
  measuredOn: string;
  source: typeof BODY_COMPOSITION_REFERENCE_SOURCE;
  deviceModel: string;
  protocolNotes: string | null;
  weightKg: number;
  bodyFatPercent: number;
  uncertainty: {
    basis: typeof BODY_COMPOSITION_UNCERTAINTY_BASES[number];
    weightStandardDeviationKg: number;
    bodyFatStandardDeviationPercentagePoints: number;
  };
  derived: {
    fatMassKg: number;
    fatFreeMassKg: number;
  };
};
