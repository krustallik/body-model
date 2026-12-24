import { describe, expect, it } from "vitest";
import { BodyCompositionReferenceMeasurementInputSchema } from "@/modules/body-composition/reference-measurement.schema";

const validInput = {
  measuredOn: "2026-12-01",
  source: "INBODY",
  deviceModel: "  InBody   770 ",
  protocolNotes: " Standardized morning measurement ",
  weightKg: 80.125,
  bodyFatPercent: 21.5,
  weightUncertaintyKg: 0.2,
  bodyFatUncertaintyPercentagePoints: 2.8,
  uncertaintyBasis: "published-study",
} as const;

describe("BodyCompositionReferenceMeasurementInputSchema", () => {
  it("keeps explicit device/protocol provenance and standard uncertainty", () => {
    expect(BodyCompositionReferenceMeasurementInputSchema.parse(validInput)).toEqual({
      ...validInput,
      deviceModel: "InBody 770",
      protocolNotes: "Standardized morning measurement",
    });
  });

  it.each([
    ["invalid calendar date", { measuredOn: "2026-02-30" }],
    ["spoofed profile", { profileId: 99 }],
    ["raw scale overwrite field", { dailyHealthData: { weightKg: 80 } }],
    ["unsupported source", { source: "scale" }],
    ["missing uncertainty", { weightUncertaintyKg: undefined }],
    ["zero uncertainty", { bodyFatUncertaintyPercentagePoints: 0 }],
    ["out-of-range body fat", { bodyFatPercent: 100.1 }],
    ["over-precision weight", { weightKg: 80.1234 }],
    ["unknown field", { bmrKcal: 1700 }],
    ["unknown uncertainty without its explicit basis", {
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
    }],
    ["partial uncertainty pair (weight missing)", { weightUncertaintyKg: null }],
    ["partial uncertainty pair (body fat missing)", { bodyFatUncertaintyPercentagePoints: null }],
    ["numeric uncertainty marked unquantified", { uncertaintyBasis: "unquantified" }],
  ])("rejects %s", (_label, patch) => {
    expect(BodyCompositionReferenceMeasurementInputSchema.safeParse({ ...validInput, ...patch }).success)
      .toBe(false);
  });

  it("represents unknown marginal standard deviations explicitly without inventing bounds", () => {
    expect(BodyCompositionReferenceMeasurementInputSchema.parse({
      ...validInput,
      deviceModel: "InBody 580",
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
    })).toMatchObject({
      deviceModel: "InBody 580",
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
    });
  });

  it("keeps direct report compartments distinct and checks rounded mass/water relationships", () => {
    expect(BodyCompositionReferenceMeasurementInputSchema.parse({
      ...validInput,
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      reportData: {
        demographics: { heightCm: 180 },
        bodyComposition: {
          totalBodyWaterL: 40,
          fatMassKg: 16,
          fatFreeMassKg: 64,
          proteinKg: 14,
          mineralsKg: 10,
          bodyCellMassKg: 39,
          bmi: 24.7,
        },
        water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.375, segmentalEcwToTbw: {} },
        metrics: { smiKgPerM2: 8.2 },
      },
    })).toMatchObject({ reportData: { bodyComposition: { fatMassKg: 16, fatFreeMassKg: 64, bodyCellMassKg: 39 } } });

    expect(BodyCompositionReferenceMeasurementInputSchema.safeParse({
      ...validInput,
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      reportData: { bodyComposition: { totalBodyWaterL: 40 }, water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.4, segmentalEcwToTbw: {} } },
    }).success).toBe(false);
  });

  it("uses the reported ECW/TBW as a cross-check within displayed water and ratio precision", () => {
    const report = {
      ...validInput,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      deviceModel: "InBody 580",
      reportData: {
        bodyComposition: { totalBodyWaterL: 52.3 },
        water: { intracellularWaterL: 32.9, extracellularWaterL: 19.4, ecwToTbw: 0.371, segmentalEcwToTbw: {} },
      },
    } as const;
    expect(BodyCompositionReferenceMeasurementInputSchema.safeParse(report).success).toBe(true);
    expect(BodyCompositionReferenceMeasurementInputSchema.safeParse({
      ...report,
      reportData: {
        ...report.reportData,
        water: { ...report.reportData.water, ecwToTbw: 0.377, segmentalEcwToTbw: {} },
      },
    }).success).toBe(false);
  });

  it("refuses more intracellular water than total water on a new report", () => {
    const withWater = (intracellularWaterL: number) => BodyCompositionReferenceMeasurementInputSchema.safeParse({
      ...validInput,
      reportData: { bodyComposition: { totalBodyWaterL: 40 }, water: { intracellularWaterL, segmentalEcwToTbw: {} } },
    });
    expect(withWater(60).error?.issues.map(({ path }) => path)).toContainEqual(["reportData", "water", "intracellularWaterL"]);
    expect(withWater(25).error?.issues.some(({ path }) => path.includes("water")) ?? false).toBe(false);
  });
});
