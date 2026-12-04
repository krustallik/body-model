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
});
