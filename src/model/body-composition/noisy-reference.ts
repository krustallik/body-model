export type NoisyBodyCompositionReference = {
  measurementId: number;
  enteredAt: string;
  schemaVersion: 1;
  measuredOn: string;
  source: "INBODY";
  deviceModel: string;
  protocolNotes: string | null;
  weightKg: number;
  bodyFatPercent: number;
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
