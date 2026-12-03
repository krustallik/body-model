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
    basis: "device-reported" | "published-study" | "operator-estimate";
    weightStandardDeviationKg: number;
    bodyFatStandardDeviationPercentagePoints: number;
  };
  derived: {
    fatMassKg: number;
    fatFreeMassKg: number;
  };
};
