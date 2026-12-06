import { calculateAge } from "@/model/age";
import {
  calculateExtracellularFluidMassKg,
  calculateGlycogenAssociatedMassKg,
} from "@/model/body-composition/state";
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
