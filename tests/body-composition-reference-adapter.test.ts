import { describe, expect, it } from "vitest";
import { bodyCompositionReferencesAsOf } from "@/modules/body-composition/reference-measurement.adapter";
import type { BodyCompositionReferenceMeasurementDto } from "@/modules/body-composition/reference-measurement.schema";

function measurement(input: Partial<BodyCompositionReferenceMeasurementDto> = {}): BodyCompositionReferenceMeasurementDto {
  return {
    id: 1,
    measuredOn: "2026-12-01",
    enteredAt: "2026-12-01T10:00:00.000Z",
    source: "INBODY",
    deviceModel: "InBody 770",
    protocolNotes: null,
    weightKg: 80,
    bodyFatPercent: 20,
    weightUncertaintyKg: 0.3,
    bodyFatUncertaintyPercentagePoints: 2.5,
    uncertaintyBasis: "published-study",
    schemaVersion: 1,
    reportData: null,
    ...input,
  };
}

describe("bodyCompositionReferencesAsOf", () => {
  it("preserves uncertainty/provenance and derives fat mass without a correction", () => {
    expect(bodyCompositionReferencesAsOf([measurement()], {
      measuredOnThrough: "2026-12-01",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    })).toEqual([{
      measurementId: 1,
      enteredAt: "2026-12-01T10:00:00.000Z",
      schemaVersion: 1,
      measuredOn: "2026-12-01",
      source: "INBODY",
      deviceModel: "InBody 770",
      protocolNotes: null,
      weightKg: 80,
      bodyFatPercent: 20,
      reportData: null,
      uncertainty: {
        basis: "published-study",
        weightStandardDeviationKg: 0.3,
        bodyFatStandardDeviationPercentagePoints: 2.5,
      },
      derived: { fatMassKg: 16, fatFreeMassKg: 64 },
    }]);
  });

  it("carries an explicit unquantified status without deriving numeric error bounds", () => {
    expect(bodyCompositionReferencesAsOf([measurement({
      deviceModel: "InBody 580",
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
    })], {
      measuredOnThrough: "2026-12-01",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    })).toMatchObject([{
      deviceModel: "InBody 580",
      uncertainty: {
        basis: "unquantified",
        weightStandardDeviationKg: null,
        bodyFatStandardDeviationPercentagePoints: null,
      },
      derived: { fatMassKg: 16, fatFreeMassKg: 64 },
    }]);
  });

  it("uses the report's directly stated fat mass as the model baseline while retaining derived FFM", () => {
    expect(bodyCompositionReferencesAsOf([measurement({
      schemaVersion: 2,
      reportData: { bodyComposition: { fatMassKg: 16.1 } },
    })], {
      measuredOnThrough: "2026-12-01",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    })[0]?.derived).toEqual({ fatMassKg: 16.1, fatFreeMassKg: 63.9 });
  });

  it("excludes future measurements and backdated entries not yet known at the snapshot cutoff", () => {
    const records = [
      measurement({ id: 1 }),
      measurement({ id: 2, measuredOn: "2026-12-03", enteredAt: "2026-12-01T12:00:00.000Z" }),
      measurement({ id: 3, measuredOn: "2026-11-30", enteredAt: "2026-12-02T00:00:00.000Z" }),
    ];
    expect(bodyCompositionReferencesAsOf(records, {
      measuredOnThrough: "2026-12-02",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    }).map((reference) => reference.measuredOn)).toEqual(["2026-12-01"]);
  });

  it("requires both a real measured date and a timestamp cutoff", () => {
    expect(() => bodyCompositionReferencesAsOf([], {
      measuredOnThrough: "2026-02-30",
      enteredBefore: "2026-03-01T00:00:00Z",
    })).toThrow("measuredOnThrough");
    expect(() => bodyCompositionReferencesAsOf([], {
      measuredOnThrough: "2026-03-01",
      enteredBefore: "not-a-time",
    })).toThrow("enteredBefore");
  });
});
