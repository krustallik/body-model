import type { PhysiologicalSimulatorParameters } from "@/model/physiological-simulator";
import type { GlycogenParameters } from "@/model/body-composition/glycogen";
import { usesWalkingBandsV2 } from "./model-version";

/** The parameters that the model version decides, on top of the stored numbers. */
export function withVersionedParameters(
  parameters: PhysiologicalSimulatorParameters,
  modelVersion: string,
): PhysiologicalSimulatorParameters {
  const { walkingBands, ...rest } = parameters;
  void walkingBands;
  return usesWalkingBandsV2(modelVersion) ? { ...rest, walkingBands: "v2" } : rest;
}

/** The simulator parameters of a stored episode row. */
export function episodeSimulatorParameters(
  record: {
    modelVersion: string;
    dynamicRmrFatCoefficient: number;
    dynamicRmrLeanCoefficient: number;
    dynamicRmrCalibrationOffsetKcalPerDay: number;
    baselineEnergyIntakeKcalPerDay: number;
    adaptiveThermogenesisBeta: number;
    adaptiveThermogenesisTimeConstantDays: number;
    weightProcessNoiseVarianceKg2PerDay: number;
    weightMeasurementNoiseVarianceKg2: number;
  },
  glycogenParameters: GlycogenParameters,
): PhysiologicalSimulatorParameters {
  return withVersionedParameters({
    rmrParameters: {
      fatMassKcalPerKgPerDay: record.dynamicRmrFatCoefficient,
      leanTissueKcalPerKgPerDay: record.dynamicRmrLeanCoefficient,
      calibrationOffsetKcalPerDay: record.dynamicRmrCalibrationOffsetKcalPerDay,
    },
    glycogenParameters,
    baselineEnergyIntakeKcalPerDay: record.baselineEnergyIntakeKcalPerDay,
    adaptiveThermogenesis: {
      beta: record.adaptiveThermogenesisBeta,
      timeConstantDays: record.adaptiveThermogenesisTimeConstantDays,
    },
    weightFilter: {
      processNoiseVarianceKg2PerDay: record.weightProcessNoiseVarianceKg2PerDay,
      measurementNoiseVarianceKg2: record.weightMeasurementNoiseVarianceKg2,
    },
  }, record.modelVersion);
}
