import { describe, expect, it } from "vitest";
import { deriveInBodyReportValues, InBodyReportDataSchema } from "@/model/body-composition/inbody-report-data";
import { BodyCompositionReferenceMeasurementInputSchema } from "@/modules/body-composition/reference-measurement.schema";

const reportData = {
  demographics: { heightCm: 180, ageYears: 30, sex: "male" as const },
  bodyComposition: {
    totalBodyWaterL: 40,
    bodyCellMassKg: 39,
    proteinKg: 14,
    mineralsKg: 10,
    skeletalMuscleMassKg: 25,
  },
  water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.375, segmentalEcwToTbw: { rightArm: 0.375 } },
  metrics: { smiKgPerM2: 7.7 },
};

describe("InBody report data", () => {
  it("keeps report outputs distinct and derives only arithmetic values with explicit inputs", () => {
    const parsed = InBodyReportDataSchema.parse(reportData);
    const derived = deriveInBodyReportValues({
      weightKg: 80,
      bodyFatPercent: 20,
      reportData: parsed,
      profileHeightCm: 175,
    });

    expect(derived).toMatchObject({
      fatMassKg: 16,
      fatFreeMassKg: 64,
      totalBodyWaterPercent: 50,
      ecwToTbw: 0.375,
      bmiHeightSource: "report",
      bodyCellMassKg: 39,
    });
    expect(derived.bmi).toBeCloseTo(80 / 1.8 ** 2, 10);
    expect(derived.smiKgPerM2).toBe(7.7);
  });

  it("rejects inconsistent water totals and duplicate/unreadable impedance entries", () => {
    expect(InBodyReportDataSchema.safeParse({
      bodyComposition: { totalBodyWaterL: 40 },
      water: { intracellularWaterL: 24, extracellularWaterL: 15, segmentalEcwToTbw: {} },
    }).success).toBe(false);
    expect(InBodyReportDataSchema.safeParse({
      impedanceReadings: [
        { frequencyKHz: 50, segment: "trunk", impedanceOhms: 40 },
        { frequencyKHz: 50, segment: "trunk", impedanceOhms: 41 },
      ],
    }).success).toBe(false);
    expect(InBodyReportDataSchema.safeParse({
      impedanceReadings: [{ frequencyKHz: 100, segment: "trunk", impedanceOhms: 40 }],
    }).success).toBe(false);
  });

  it("rejects report body components that do not reconcile with weight-derived fat-free mass", () => {
    const result = BodyCompositionReferenceMeasurementInputSchema.safeParse({
      measuredOn: "2026-12-01",
      source: "INBODY",
      deviceModel: "InBody 580",
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      reportData: {
        bodyComposition: { totalBodyWaterL: 40, proteinKg: 14, mineralsKg: 9 },
      },
    });
    expect(result.success).toBe(false);
  });
});
