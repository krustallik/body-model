import { z } from "zod";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { CalendarDateSchema } from "@/modules/days/day.schema";

export type { NoisyBodyCompositionReference } from "@/model/body-composition/noisy-reference";

export const BODY_COMPOSITION_REFERENCE_SOURCE = "INBODY" as const;
export const BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION = 1 as const;

export const BODY_COMPOSITION_UNCERTAINTY_BASES = [
  "device-reported",
  "published-study",
  "operator-estimate",
  "unquantified",
] as const;

const measuredValue = (maximum: number) => z.number().finite().positive().max(maximum)
  .refine((value) => Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7,
    "measurement values may have at most three decimal places");

/**
 * Uncertainty values, when available, are marginal standard deviations (1 SD),
 * not confidence intervals. Unknown uncertainty is explicit; no device-
 * independent default is applied.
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
  weightUncertaintyKg: measuredValue(MODEL_INPUT_LIMITS.weightKg.maximumInclusive).nullable(),
  bodyFatUncertaintyPercentagePoints: measuredValue(100).nullable(),
  uncertaintyBasis: z.enum(BODY_COMPOSITION_UNCERTAINTY_BASES),
}).strict().superRefine((value, context) => {
  const bothUnknown = value.weightUncertaintyKg === null
    && value.bodyFatUncertaintyPercentagePoints === null;
  const bothQuantified = value.weightUncertaintyKg !== null
    && value.bodyFatUncertaintyPercentagePoints !== null;
  if (value.uncertaintyBasis === "unquantified" ? !bothUnknown : !bothQuantified) {
    context.addIssue({
      code: "custom",
      path: ["uncertaintyBasis"],
      message: "unquantified requires both marginal standard deviations to be unknown; quantified bases require both values",
    });
  }
});

export type BodyCompositionReferenceMeasurementInput =
  z.infer<typeof BodyCompositionReferenceMeasurementInputSchema>;

export type BodyCompositionReferenceMeasurementDto = BodyCompositionReferenceMeasurementInput & {
  id: number;
  enteredAt: string;
  schemaVersion: typeof BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION;
};
