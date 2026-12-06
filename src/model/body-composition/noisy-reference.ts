import type { InBodyReportData } from "./inbody-report-data";

export type NoisyBodyCompositionReference = {
  measurementId: number;
  enteredAt: string;
  schemaVersion: 1 | 2;
  measuredOn: string;
  source: "INBODY";
  deviceModel: string;
  protocolNotes: string | null;
  weightKg: number;
  bodyFatPercent: number;
  reportData: InBodyReportData | null;
  uncertainty: {
    basis: "device-reported" | "published-study" | "operator-estimate" | "unquantified";
    weightStandardDeviationKg: number | null;
    bodyFatStandardDeviationPercentagePoints: number | null;
  };
  derived: {
    fatMassKg: number;
    fatFreeMassKg: number;
  };
};
