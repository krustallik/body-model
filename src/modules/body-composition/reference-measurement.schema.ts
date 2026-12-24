import { z } from "zod";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { InBodyReportDataSchema, type InBodyReportData } from "@/model/body-composition/inbody-report-data";
import { CalendarDateSchema } from "@/modules/days/day.schema";

export { InBodyReportDataSchema } from "@/model/body-composition/inbody-report-data";
export type { InBodyReportData } from "@/model/body-composition/inbody-report-data";

export type { NoisyBodyCompositionReference } from "@/model/body-composition/noisy-reference";

export const BODY_COMPOSITION_REFERENCE_SOURCE = "INBODY" as const;
export const BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION = 2 as const;
export const LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION = 1 as const;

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
  reportData: InBodyReportDataSchema.nullable().optional(),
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
  const report = value.reportData;
  if (report) {
    const derivedFatMassKg = value.weightKg * value.bodyFatPercent / 100;
    const body = report.bodyComposition;
    const reconciledFatMassKg = body?.fatMassKg ?? derivedFatMassKg;
    const intracellular = report.water?.intracellularWaterL;
    if (body?.totalBodyWaterL !== undefined && intracellular !== undefined && intracellular > body.totalBodyWaterL + 0.1) {
      context.addIssue({ code: "custom", path: ["reportData", "water", "intracellularWaterL"], message: "ICW cannot exceed TBW" });
    }
    const derivedFatFreeMassKg = value.weightKg - reconciledFatMassKg;
    if (body?.fatMassKg !== undefined && Math.abs(derivedFatMassKg - body.fatMassKg) > 0.2) {
      context.addIssue({ code: "custom", path: ["reportData", "bodyComposition", "fatMassKg"], message: "reported fat mass must agree with weight and body-fat percentage within report rounding" });
    }
    if (body?.fatFreeMassKg !== undefined && Math.abs(derivedFatFreeMassKg - body.fatFreeMassKg) > 0.2) {
      context.addIssue({ code: "custom", path: ["reportData", "bodyComposition", "fatFreeMassKg"], message: "reported fat-free mass must agree with weight and body-fat percentage within report rounding" });
    }
    if (body?.bmi !== undefined && report.demographics?.heightCm !== undefined) {
      const bmi = value.weightKg / (report.demographics.heightCm / 100) ** 2;
      if (Math.abs(bmi - body.bmi) > 0.2) {
        context.addIssue({ code: "custom", path: ["reportData", "bodyComposition", "bmi"], message: "reported BMI must agree with report weight and height within rounding" });
      }
    }
    if (body?.totalBodyWaterL !== undefined && body.proteinKg !== undefined && body.mineralsKg !== undefined
        && Math.abs(derivedFatFreeMassKg - body.totalBodyWaterL - body.proteinKg - body.mineralsKg) > 0.2) {
      context.addIssue({
        code: "custom",
        path: ["reportData", "bodyComposition"],
        message: "reported water, protein, and minerals must reconcile with derived fat-free mass within report rounding",
      });
    }
    if (body?.mineralsKg !== undefined && body.boneMineralContentKg !== undefined
        && body.boneMineralContentKg > body.mineralsKg + 0.1) {
      context.addIssue({
        code: "custom",
        path: ["reportData", "bodyComposition", "boneMineralContentKg"],
        message: "bone mineral content cannot exceed total mineral mass",
      });
    }
  }
});

export type BodyCompositionReferenceMeasurementInput =
  z.infer<typeof BodyCompositionReferenceMeasurementInputSchema>;

export type BodyCompositionReferenceMeasurementDto = BodyCompositionReferenceMeasurementInput & {
  id: number;
  enteredAt: string;
  schemaVersion: typeof LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION | typeof BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION;
  reportData: InBodyReportData | null;
};
