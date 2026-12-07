import { calculateAge } from "@/model/age";
import {
  calculateExtracellularFluidMassKg,
  calculateGlycogenAssociatedWaterKg,
  calculateGlycogenAssociatedMassKg,
  calculateExtracellularFluidLiters,
} from "@/model/body-composition/state";
import { EXTRACELLULAR_FLUID_MODEL } from "@/model/body-composition/constants";
import type { NoisyBodyCompositionReference } from "@/model/body-composition/noisy-reference";
import { createDynamicRmrParameters } from "@/model/dynamic-rmr";
import { calculateRmr } from "@/model/rmr";
import {
  initializeWeightFilterState,
  updateWeightFilterWithMeasurement,
} from "@/model/weight-observation-filter";
import type {
  PhysiologicalSimulatorParameters,
  PhysiologicalSimulatorState,
} from "@/model/physiological-simulator";

export type InBodyWaterProjectionAnchor = {
  /** Device-reported total body water where available, otherwise arithmetic closure. */
  totalBodyWaterL: number | null;
  /** Device-reported intracellular water where available, otherwise arithmetic closure. */
  intracellularWaterL: number | null;
  extracellularWaterL: number;
  baselineModelGlycogenKg: number;
};

/**
 * Creates a forecast-only water anchor from report compartments. Only direct
 * report values and arithmetic closure (TBW = ICW + ECW) are used; no water
 * compartment is inferred from lean mass or from a device correction.
 */
export function createInBodyWaterProjectionAnchor(input: {
  reference: NoisyBodyCompositionReference;
  baselineGlycogenKg: number;
}): InBodyWaterProjectionAnchor | null {
  const report = input.reference.reportData;
  const totalReported = report?.bodyComposition?.totalBodyWaterL;
  const intracellularReported = report?.water?.intracellularWaterL;
  const extracellularReported = report?.water?.extracellularWaterL;
  if (extracellularReported === undefined) return null;

  const totalBodyWaterL = totalReported
    ?? (intracellularReported === undefined ? null : intracellularReported + extracellularReported);
  const intracellularWaterL = intracellularReported
    ?? (totalBodyWaterL === null ? null : totalBodyWaterL - extracellularReported);
  if (totalBodyWaterL !== null && totalBodyWaterL <= 0
      || intracellularWaterL !== null && intracellularWaterL <= 0
      || !Number.isFinite(input.baselineGlycogenKg) || input.baselineGlycogenKg < 0) {
    throw new RangeError("InBody water compartments cannot anchor a positive forecast state");
  }
  if (totalBodyWaterL !== null && intracellularWaterL !== null
      && Math.abs(totalBodyWaterL - intracellularWaterL - extracellularReported) > 0.2) {
    throw new RangeError("InBody water compartments do not reconcile at the forecast baseline");
  }
  return {
    totalBodyWaterL,
    intracellularWaterL,
    extracellularWaterL: extracellularReported,
    baselineModelGlycogenKg: input.baselineGlycogenKg,
  };
}

/**
 * Projects InBody water compartments using only the existing Hall model
 * transitions: ECW follows the existing ECF state, while glycogen-associated
 * intracellular water follows the existing 2.7 kg/kg model. The remaining
 * measured ICW component is held at its dated baseline; no new dynamics are
 * asserted for it.
 */
export function projectInBodyWaterCompartments(input: {
  anchor: InBodyWaterProjectionAnchor;
  state: PhysiologicalSimulatorState;
}): {
  totalBodyWaterL: number | null;
  intracellularWaterL: number | null;
  extracellularWaterL: number;
  ecwToTbw: number | null;
} {
  const extracellularWaterL = calculateExtracellularFluidLiters(input.state);
  const glycogenWaterDeltaL = (calculateGlycogenAssociatedWaterKg(input.state.glycogenKg)
    - calculateGlycogenAssociatedWaterKg(input.anchor.baselineModelGlycogenKg))
    / EXTRACELLULAR_FLUID_MODEL.waterDensityKgPerLiter;
  const intracellularWaterL = input.anchor.intracellularWaterL === null
    ? null
    : input.anchor.intracellularWaterL + glycogenWaterDeltaL;
  const totalBodyWaterL = intracellularWaterL === null
    ? input.anchor.totalBodyWaterL === null
      ? null
      : input.anchor.totalBodyWaterL + glycogenWaterDeltaL
        + extracellularWaterL - input.anchor.extracellularWaterL
    : intracellularWaterL + extracellularWaterL;
  if (intracellularWaterL !== null && intracellularWaterL <= 0
      || totalBodyWaterL !== null && totalBodyWaterL <= 0) {
    throw new RangeError("Projected InBody water compartments must remain positive");
  }
  return {
    totalBodyWaterL,
    intracellularWaterL,
    extracellularWaterL,
    ecwToTbw: totalBodyWaterL === null ? null : extracellularWaterL / totalBodyWaterL,
  };
}

/**
 * Reconciles an InBody point with the existing simulator's non-overlapping
 * compartments. The report supplies total mass and fat mass; glycogen and ECF
 * stay at the model's as-of values, while residual non-fat tissue closes mass.
 */
export function applyInBodyForecastBaseline(input: {
  state: PhysiologicalSimulatorState;
  parameters: PhysiologicalSimulatorParameters;
  reference: NoisyBodyCompositionReference;
  baselineDate?: string;
  profile: { sex: "male" | "female"; dateOfBirth: string; heightCm: number };
}): { state: PhysiologicalSimulatorState; parameters: PhysiologicalSimulatorParameters } {
  const fatMassKg = input.reference.derived.fatMassKg;
  const reportedEcwLiters = input.reference.reportData?.water?.extracellularWaterL;
  const extracellularFluidLiters = reportedEcwLiters
    ?? input.state.baselineExtracellularFluidLiters + input.state.extracellularFluidDeviationLiters;
  const extracellularFluidKg = calculateExtracellularFluidMassKg(
    extracellularFluidLiters,
  );
  const leanTissueKg = input.reference.weightKg - fatMassKg
    - calculateGlycogenAssociatedMassKg(input.state.glycogenKg)
    - extracellularFluidKg;
  if (!Number.isFinite(fatMassKg) || fatMassKg <= 0
      || !Number.isFinite(leanTissueKg) || leanTissueKg <= 0) {
    throw new RangeError("InBody reference cannot be reconciled with the current model water and glycogen state");
  }

  const weightFilterUpdate = input.state.weightFilterState
    ? updateWeightFilterWithMeasurement({
      predictedState: input.state.weightFilterState,
      measuredWeightKg: input.reference.weightKg,
      measurementNoiseVarianceKg2: input.parameters.weightFilter.measurementNoiseVarianceKg2,
    }).state
    : initializeWeightFilterState({
      measuredWeightKg: input.reference.weightKg,
      measurementNoiseVarianceKg2: input.parameters.weightFilter.measurementNoiseVarianceKg2,
    });
  const state: PhysiologicalSimulatorState = {
    ...input.state,
    fatMassKg,
    leanTissueKg,
    ...(reportedEcwLiters === undefined ? {} : {
      baselineExtracellularFluidLiters: reportedEcwLiters,
      extracellularFluidDeviationLiters: 0,
    }),
    weightFilterState: weightFilterUpdate,
  };
  const ageYears = calculateAge(input.profile.dateOfBirth, input.baselineDate ?? input.reference.measuredOn);
  const initialRmrKcalPerDay = calculateRmr({
    sex: input.profile.sex,
    weightKg: input.reference.weightKg,
    heightCm: input.profile.heightCm,
    ageYears,
  });
  const parameters: PhysiologicalSimulatorParameters = {
    ...input.parameters,
    rmrParameters: createDynamicRmrParameters({
      initialRmrKcalPerDay,
      initialFatMassKg: fatMassKg,
      initialLeanTissueKg: leanTissueKg,
    }),
  };
  return { state, parameters };
}
