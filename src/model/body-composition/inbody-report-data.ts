import { z } from "zod";

const reportValue = (maximum: number) => z.number().finite().min(0).max(maximum)
  .refine((value) => Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7,
    "report values may have at most three decimal places");

const segments = ["rightArm", "leftArm", "trunk", "rightLeg", "leftLeg"] as const;
// InBody 580 reports display TBW/ECW to 0.1 L and ECW/TBW to 0.001.
const WATER_REPORT_HALF_STEP_L = 0.05;
const ECW_TO_TBW_REPORT_HALF_STEP = 0.0005;
const segmentValues = (maximum: number) => z.object({
  rightArm: reportValue(maximum).optional(),
  leftArm: reportValue(maximum).optional(),
  trunk: reportValue(maximum).optional(),
  rightLeg: reportValue(maximum).optional(),
  leftLeg: reportValue(maximum).optional(),
}).strict();
const positiveReportValue = (maximum: number) => reportValue(maximum).refine((value) => value > 0);

/** Values transcribed from the dated device report. Field names encode units. */
export const InBodyReportDataSchema = z.object({
  reportTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  demographics: z.object({
    heightCm: positiveReportValue(250).optional(),
    ageYears: z.number().int().min(3).max(120).optional(),
    sex: z.enum(["male", "female"]).optional(),
  }).strict().optional(),
  bodyComposition: z.object({
    totalBodyWaterL: positiveReportValue(250).optional(),
    fatMassKg: positiveReportValue(300).optional(),
    fatFreeMassKg: positiveReportValue(300).optional(),
    bodyCellMassKg: positiveReportValue(300).optional(),
    bmi: positiveReportValue(150).optional(),
    proteinKg: positiveReportValue(100).optional(),
    mineralsKg: positiveReportValue(30).optional(),
    softLeanMassKg: positiveReportValue(300).optional(),
    skeletalMuscleMassKg: positiveReportValue(200).optional(),
    boneMineralContentKg: positiveReportValue(30).optional(),
    visceralFatAreaCm2: positiveReportValue(1_000).optional(),
  }).strict().optional(),
  water: z.object({
    intracellularWaterL: positiveReportValue(200).optional(),
    extracellularWaterL: positiveReportValue(100).optional(),
    ecwToTbw: reportValue(1).optional(),
    segmentalEcwToTbw: segmentValues(1),
  }).strict().optional(),
  segmentalLean: z.object({
    massKg: segmentValues(200),
    referencePercent: segmentValues(500),
  }).strict().optional(),
  segmentalFat: z.object({
    massKg: segmentValues(100),
    referencePercent: segmentValues(500),
  }).strict().optional(),
  phaseAngleDegrees: z.object({
    wholeBody: positiveReportValue(30).optional(),
    segments: segmentValues(30),
  }).strict().optional(),
  metrics: z.object({
    bmrKcalPerDay: positiveReportValue(10_000).optional(),
    smiKgPerM2: positiveReportValue(100).optional(),
    waistHipRatio: positiveReportValue(3).optional(),
    obesityDegreePercent: positiveReportValue(500).optional(),
    inBodyScore: reportValue(100).optional(),
    targetWeightKg: positiveReportValue(300).optional(),
    weightControlKg: z.number().finite().min(-300).max(300).optional(),
    fatControlKg: z.number().finite().min(-300).max(300).optional(),
    muscleControlKg: z.number().finite().min(-300).max(300).optional(),
    bodyBalanceAssessment: z.string().trim().max(100).nullable().optional(),
  }).strict().optional(),
  impedanceReadings: z.array(z.object({
    frequencyKHz: z.union([z.literal(5), z.literal(50), z.literal(250), z.literal(500)]),
    segment: z.enum(segments),
    impedanceOhms: positiveReportValue(10_000),
  }).strict()).max(20).optional(),
}).strict().superRefine((report, context) => {
  const water = report.bodyComposition?.totalBodyWaterL;
  const intracellular = report.water?.intracellularWaterL;
  const extracellular = report.water?.extracellularWaterL;
  const totalBodyWaterForRatio = water
    ?? (intracellular === undefined || extracellular === undefined ? undefined : intracellular + extracellular);
  if (water !== undefined && intracellular !== undefined && extracellular !== undefined
      && Math.abs(water - intracellular - extracellular) > 0.2) {
    context.addIssue({
      code: "custom",
      path: ["water"],
      message: "reported ICW and ECW must reconcile with TBW within report rounding",
    });
  }
  if (water !== undefined && extracellular !== undefined && extracellular > water + 0.1) {
    context.addIssue({ code: "custom", path: ["water", "extracellularWaterL"], message: "ECW cannot exceed TBW" });
  }
  if (totalBodyWaterForRatio !== undefined && extracellular !== undefined && report.water?.ecwToTbw !== undefined) {
    if (totalBodyWaterForRatio <= WATER_REPORT_HALF_STEP_L) {
      context.addIssue({
        code: "custom",
        path: ["water", "ecwToTbw"],
        message: "reported ECW/TBW must agree with the displayed TBW/ECW and ratio rounding",
      });
    } else {
      const minimumRoundedRatio = Math.max(0, extracellular - WATER_REPORT_HALF_STEP_L)
        / (totalBodyWaterForRatio + WATER_REPORT_HALF_STEP_L);
      const maximumRoundedRatio = (extracellular + WATER_REPORT_HALF_STEP_L)
        / (totalBodyWaterForRatio - WATER_REPORT_HALF_STEP_L);
      const minimumReportedRatio = report.water.ecwToTbw - ECW_TO_TBW_REPORT_HALF_STEP;
      const maximumReportedRatio = report.water.ecwToTbw + ECW_TO_TBW_REPORT_HALF_STEP;
      if (maximumRoundedRatio < minimumReportedRatio || minimumRoundedRatio > maximumReportedRatio) {
        context.addIssue({
          code: "custom",
          path: ["water", "ecwToTbw"],
          message: "reported ECW/TBW must agree with the displayed TBW/ECW and ratio rounding",
        });
      }
    }
  }
  if (intracellular !== undefined && report.bodyComposition?.proteinKg !== undefined
      && report.bodyComposition.bodyCellMassKg !== undefined
      && Math.abs(intracellular + report.bodyComposition.proteinKg - report.bodyComposition.bodyCellMassKg) > 0.2) {
    context.addIssue({ code: "custom", path: ["bodyComposition", "bodyCellMassKg"], message: "body cell mass must agree with ICW plus protein within report rounding" });
  }
  const readings = report.impedanceReadings ?? [];
  const readingKeys = readings.map(({ frequencyKHz, segment }) => `${frequencyKHz}:${segment}`);
  if (new Set(readingKeys).size !== readingKeys.length) {
    context.addIssue({ code: "custom", path: ["impedanceReadings"], message: "impedance readings must be unique by frequency and segment" });
  }
});

export type InBodyReportData = z.infer<typeof InBodyReportDataSchema>;

/** Locally derived report values stay distinct from device-reported inputs. */
export function deriveInBodyReportValues(input: {
  weightKg: number;
  bodyFatPercent: number;
  reportData: InBodyReportData | null;
  profileHeightCm?: number | null;
}) {
  const report = input.reportData;
  const calculatedFatMassKg = input.weightKg * input.bodyFatPercent / 100;
  const fatMassKg = report?.bodyComposition?.fatMassKg ?? calculatedFatMassKg;
  const heightCm = report?.demographics?.heightCm ?? input.profileHeightCm ?? null;
  const totalBodyWaterL = report?.bodyComposition?.totalBodyWaterL;
  const intracellularWaterL = report?.water?.intracellularWaterL;
  const extracellularWaterL = report?.water?.extracellularWaterL;
  const proteinKg = report?.bodyComposition?.proteinKg;
  return {
    fatMassKg,
    calculatedFatMassKg,
    fatFreeMassKg: report?.bodyComposition?.fatFreeMassKg ?? input.weightKg - fatMassKg,
    totalBodyWaterPercent: totalBodyWaterL === undefined ? null : totalBodyWaterL / input.weightKg * 100,
    ecwToTbw: totalBodyWaterL === undefined || extracellularWaterL === undefined
      ? null : extracellularWaterL / totalBodyWaterL,
    reportedEcwToTbw: report?.water?.ecwToTbw ?? null,
    bmi: report?.bodyComposition?.bmi ?? (heightCm === null ? null : input.weightKg / (heightCm / 100) ** 2),
    calculatedBmi: heightCm === null ? null : input.weightKg / (heightCm / 100) ** 2,
    bmiHeightSource: heightCm === null ? null : report?.demographics?.heightCm === undefined ? "profile" as const : "report" as const,
    bodyCellMassKg: report?.bodyComposition?.bodyCellMassKg
      ?? (intracellularWaterL === undefined || proteinKg === undefined ? null : intracellularWaterL + proteinKg),
    calculatedBodyCellMassKg: intracellularWaterL === undefined || proteinKg === undefined
      ? null : intracellularWaterL + proteinKg,
    smiKgPerM2: report?.metrics?.smiKgPerM2 ?? null,
  };
}
