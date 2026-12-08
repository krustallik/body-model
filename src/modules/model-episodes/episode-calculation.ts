import {
  calibratePersonalization,
  type CalibrationDay,
  type PersonalizationCalibrationResult,
} from "@/model/personalization-calibration";
import { simulateDays } from "@/model/physiological-simulator";
import type {
  PhysiologicalDailyInput,
  PhysiologicalSimulatorOptions,
  PhysiologicalSimulatorParameters,
  PhysiologicalSimulatorState,
  SimulationDayResult,
} from "@/model/physiological-simulator";
import type { ExpenditurePersonalization } from "@/model/dynamic-daily-expenditure";
import {
  calculateExtracellularFluidLiters,
  calculateExtracellularFluidMassKg,
  calculateGlycogenAssociatedMassKg,
} from "@/model/body-composition/state";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { addCalendarDays } from "./model-calendar";
import type {
  BuiltSimulationDay,
  DailyModelStateWrite,
  ModelDaySourceQuality,
  PersistedEpisode,
} from "./model-episode.types";
import { analyzeStateContinuityThroughInBody } from "./unknown-intervals";

export type EpisodeCalculation = {
  calibration: PersonalizationCalibrationResult;
  calibrationNutritionDiagnostics: {
    observedNutritionDays: number;
    imputedNutritionDays: number;
    missingNutritionDays: number;
    calibrationEligibleObservedDays: number;
    calibrationExcludedDependentDays: number;
    firstImputedNutritionDate: string | null;
  };
  dailyStates: DailyModelStateWrite[];
  calibrationInputFingerprint: string;
  replayMode: "full" | "suffix";
  latestModeledDate: string | null;
  unknownIntervals: import("./model-episode.types").UnknownIntervalWrite[];
  continuityStatus: "resolved" | "awaiting-recovery";
};

function calibrationHistory(days: readonly BuiltSimulationDay[]): CalibrationDay[] {
  return days.map(({ input }) => ({
    date: input.date,
    measuredWeightKg: input.measuredWeightKg ?? null,
    simulatorInput: {
      caloriesKcal: input.caloriesKcal,
      proteinG: input.proteinG,
      fatG: input.fatG,
      carbsG: input.carbsG,
      outsideWorkWalkingDistanceKm: input.outsideWorkWalkingDistanceKm,
      averageWalkingSpeedKmh: input.averageWalkingSpeedKmh,
      strengthTrainingMinutes: input.strengthTrainingMinutes,
      workoutActivity: input.workoutActivity
        ? { events: input.workoutActivity.events.map((event) => ({ ...event })) }
        : undefined,
      occupationalActivity: {
        ...input.occupationalActivity,
        intervals: input.occupationalActivity.intervals?.map((interval) => ({ ...interval })),
      },
      sodiumChangeMgPerDay: input.sodiumChangeMgPerDay,
    },
  }));
}

/**
 * A dated InBody report that resets the saved body state on its measured date.
 * Fat and ECW (when reported) are taken from the report; lean tissue closes the
 * weight balance against the model's glycogen. Glycogen itself is not measured.
 */
export type InBodyStateAnchor = {
  measurementId: number;
  measuredOn: string;
  deviceModel: string;
  weightKg: number;
  fatMassKg: number;
  /** Reported extracellular water; null keeps the modeled extracellular fluid. */
  extracellularWaterL: number | null;
};

export class InBodyStateAnchorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InBodyStateAnchorError";
  }
}

/** Applies one anchor to a complete model end state. Pure: returns a new state. */
export function applyInBodyStateAnchor(
  end: PhysiologicalSimulatorState,
  anchor: InBodyStateAnchor,
): PhysiologicalSimulatorState {
  const extracellularLiters = anchor.extracellularWaterL ?? calculateExtracellularFluidLiters(end);
  const leanTissueKg = anchor.weightKg
    - anchor.fatMassKg
    - calculateGlycogenAssociatedMassKg(end.glycogenKg)
    - calculateExtracellularFluidMassKg(extracellularLiters);
  if (!(anchor.fatMassKg > 0) || !(leanTissueKg > 0)) {
    throw new InBodyStateAnchorError(
      `InBody ${anchor.measuredOn} cannot anchor a positive fat and lean state`,
    );
  }
  return {
    ...end,
    fatMassKg: anchor.fatMassKg,
    leanTissueKg,
    extracellularFluidDeviationLiters: extracellularLiters - end.baselineExtracellularFluidLiters,
  };
}

/**
 * Runs the simulator in segments split at InBody dates. On each anchor date the
 * complete end state is replaced by the report-anchored state, and later days
 * continue from it. Days without an anchor follow the unchanged simulator.
 */
export function simulateWithInBodyAnchors(input: {
  initialState: PhysiologicalSimulatorState;
  parameters: PhysiologicalSimulatorParameters;
  days: readonly PhysiologicalDailyInput[];
  options: PhysiologicalSimulatorOptions;
  personalization?: ExpenditurePersonalization;
  anchors: readonly InBodyStateAnchor[];
}): { results: SimulationDayResult[]; anchoredDates: Map<string, InBodyStateAnchor> } {
  const anchorByDate = new Map(input.anchors.map((anchor) => [anchor.measuredOn, anchor] as const));
  const results: SimulationDayResult[] = [];
  const anchoredDates = new Map<string, InBodyStateAnchor>();
  const simulateSegment = (initialState: PhysiologicalSimulatorState, days: readonly PhysiologicalDailyInput[]) =>
    simulateDays({
      initialState,
      parameters: input.parameters,
      days,
      options: input.options,
      personalization: input.personalization,
    });
  let state = input.initialState;
  let segmentStart = 0;
  for (let index = 0; index < input.days.length; index += 1) {
    // A bridged gap leaves a calendar jump. The simulator needs consecutive
    // days, so flush the contiguous segment and carry its last end state over
    // the unknown days; the next dated report then anchors that carried state.
    const jumpsGap = index > 0 && input.days[index].date !== addCalendarDays(input.days[index - 1].date, 1);
    if (jumpsGap && index > segmentStart) {
      const segment = simulateSegment(state, input.days.slice(segmentStart, index));
      results.push(...segment);
      const last = segment.at(-1);
      if (last === undefined || last.status !== "complete") {
        throw new InBodyStateAnchorError(`model day ${input.days[index - 1].date} is incomplete before a bridged gap`);
      }
      state = last.endState;
      segmentStart = index;
    }
    const anchor = anchorByDate.get(input.days[index].date);
    if (anchor === undefined) continue;
    const segment = simulateSegment(state, input.days.slice(segmentStart, index + 1));
    results.push(...segment);
    const last = segment.at(-1);
    if (last === undefined || last.status !== "complete") {
      throw new InBodyStateAnchorError(`InBody ${anchor.measuredOn} falls on an incomplete model day`);
    }
    const anchoredState = applyInBodyStateAnchor(last.endState, anchor);
    results[results.length - 1] = {
      ...last,
      endState: anchoredState,
      calculations: { ...last.calculations, endWeightKg: anchor.weightKg },
    };
    anchoredDates.set(anchor.measuredOn, anchor);
    state = anchoredState;
    segmentStart = index + 1;
  }
  if (segmentStart < input.days.length) {
    results.push(...simulateSegment(state, input.days.slice(segmentStart)));
  }
  return { results, anchoredDates };
}

/** Runs robust calibration, then one coherent retrospective personalized pass. */
export function calculateEpisodeHistory(input: {
  episode: Pick<PersistedEpisode, "ecfPolicy" | "initialState" | "simulatorParameters" | "personalOffsetKcalPerDay" | "modelVersion">
    & Partial<Pick<PersistedEpisode, "initialPersonalOffsetKcalPerDay">>;
  days: readonly BuiltSimulationDay[];
  /** Production episodes only: InBody reports that reset the saved state on their dates. */
  inBodyAnchors?: readonly InBodyStateAnchor[];
  resume?: {
    fromDate: string;
    predecessorDate: string;
    predecessorState: PhysiologicalSimulatorState;
    persistedCalibrationInputFingerprint: string | null;
  };
}): EpisodeCalculation {
  const inBodyAnchors = input.inBodyAnchors ?? [];
  const continuity = analyzeStateContinuityThroughInBody(
    input.days,
    input.episode.ecfPolicy,
    new Set(inBodyAnchors.map((anchor) => anchor.measuredOn)),
  );
  const firstDependentIndex = continuity.resolvedDays.findIndex(({ sourceQuality }) => (
    sourceQuality.nutrition.source !== "observed"
    || sourceQuality.nutrition.dependency !== "observed"
  ));
  // Calibration simulates from the episode start without anchors, so it must
  // never cross a bridged gap: only the contiguous calendar prefix is eligible.
  const firstBridgeIndex = continuity.resolvedDays.findIndex((day, index) => (
    index > 0 && day.input.date !== addCalendarDays(continuity.resolvedDays[index - 1].input.date, 1)
  ));
  const eligibleLength = Math.min(
    firstDependentIndex === -1 ? continuity.resolvedDays.length : firstDependentIndex,
    firstBridgeIndex === -1 ? continuity.resolvedDays.length : firstBridgeIndex,
  );
  const calibrationEligibleDays = continuity.resolvedDays.slice(0, eligibleLength);
  const history = calibrationHistory(calibrationEligibleDays);
  // The initialization estimate may be intentionally unapplied (for example,
  // a weak estimate). Calibration must start from the episode's applied
  // parameter; that value is also part of the suffix compatibility fingerprint.
  const calibrationDefaultOffset = input.episode.personalOffsetKcalPerDay;
  const calibration = calibratePersonalization({
    initialState: input.episode.initialState,
    simulatorParameters: input.episode.simulatorParameters,
    history,
    ecfPolicy: input.episode.ecfPolicy,
    defaultParameters: {
      personalOffsetKcalPerDay: calibrationDefaultOffset,
      activityCalibration: 1,
    },
    fitMode: "offset-and-activity",
  });
  const calibrationInputFingerprint = stableSha256(JSON.stringify({
    compatibilityRevision: "episode-calibration-input-v1",
    modelVersion: input.episode.modelVersion,
    ecfPolicy: input.episode.ecfPolicy,
    initialState: input.episode.initialState,
    simulatorParameters: input.episode.simulatorParameters,
    defaultParameters: {
      personalOffsetKcalPerDay: calibrationDefaultOffset,
      activityCalibration: 1,
    },
    history,
    // Anchors change the replayed state, so a suffix must not reuse a path
    // computed without them. Empty anchors keep the pre-InBody fingerprint.
    ...(inBodyAnchors.length === 0 ? {} : { inBodyAnchors }),
  }));
  const suffixDays = input.resume === undefined
    ? []
    : continuity.resolvedDays.filter(({ input: day }) => day.date >= input.resume!.fromDate);
  const useSuffix = input.resume !== undefined
    && input.resume.fromDate > (continuity.resolvedDays[0]?.input.date ?? input.resume.fromDate)
    && input.resume.predecessorDate === addCalendarDays(input.resume.fromDate, -1)
    && input.resume.persistedCalibrationInputFingerprint === calibrationInputFingerprint
    && suffixDays.length > 0
    && !continuity.unknownIntervals.some((interval) => interval.startDate < input.resume!.fromDate
      && (interval.lastUnknownDate >= input.resume!.fromDate
        || interval.postGapObservationDates.some((date) => date >= input.resume!.fromDate)))
    && continuity.resolvedDays.some(({ input: day }) => day.date === input.resume!.predecessorDate);
  const simulationDays = useSuffix ? suffixDays : continuity.resolvedDays;
  const { results, anchoredDates } = simulateWithInBodyAnchors({
    initialState: useSuffix ? input.resume!.predecessorState : input.episode.initialState,
    parameters: input.episode.simulatorParameters,
    days: simulationDays.map(({ input: day }) => day),
    options: { ecfPolicy: input.episode.ecfPolicy },
    personalization: calibration.parameters,
    anchors: inBodyAnchors,
  });
  const dailyStates = results.map((result, index): DailyModelStateWrite => {
    if (result.status !== "complete" || result.calculations === null) {
      throw new Error(`resolved-prefix invariant violated on ${result.date}`);
    }
    const sourceQuality: ModelDaySourceQuality = { ...simulationDays[index].sourceQuality,
      issues: [...simulationDays[index].sourceQuality.issues],
      sourceObservationFields: [
        ...simulationDays[index].sourceQuality.sourceObservationFields,
      ],
      nutrition: {
        ...simulationDays[index].sourceQuality.nutrition,
        referenceDates: [...simulationDays[index].sourceQuality.nutrition.referenceDates],
        observedFields: [...simulationDays[index].sourceQuality.nutrition.observedFields],
        imputedFields: [...simulationDays[index].sourceQuality.nutrition.imputedFields],
        referenceMacroMadG: simulationDays[index].sourceQuality.nutrition.referenceMacroMadG
          ? { ...simulationDays[index].sourceQuality.nutrition.referenceMacroMadG }
          : null,
      },
      ...(result.calculations.expenditure.workoutEnergyResolution === null
        ? {}
        : {
          selectionV1: simulationDays[index].sourceQuality.selectionV1 === undefined
            ? undefined
            : {
              ...simulationDays[index].sourceQuality.selectionV1,
              energyCoverage: result.calculations.expenditure.workoutEnergyResolution.energyCoverage ?? null,
            },
          workoutEnergyResolution: {
            ...result.calculations.expenditure.workoutEnergyResolution,
            perEvent: result.calculations.expenditure.workoutEnergyResolution.perEvent.map((event) => ({
              ...event,
              ...(event.stepperEnergy ? { stepperEnergy: { ...event.stepperEnergy, heartRate: { ...event.stepperEnergy.heartRate }, selected: { ...event.stepperEnergy.selected } } } : {}),
            })),
          },
        }),
    };
    const inBodyAnchor = anchoredDates.get(result.date);
    if (inBodyAnchor !== undefined) {
      sourceQuality.inBodyAnchor = {
        measurementId: inBodyAnchor.measurementId,
        measuredOn: inBodyAnchor.measuredOn,
        deviceModel: inBodyAnchor.deviceModel,
        extracellularWaterAnchored: inBodyAnchor.extracellularWaterL !== null,
      };
    }
    const nutrition = sourceQuality.nutrition;
    return {
      date: result.date,
      status: result.status,
      dataQuality: nutrition.dependency === "observed" ? "observed" : "estimated",
      nutrition,
      sourceQuality,
      missingFields: [],
      modelVersion: input.episode.modelVersion,
      startWeightKg: result.calculations.startWeightKg,
      endWeightKg: result.calculations.endWeightKg,
      fatMassKg: result.endState.fatMassKg,
      leanTissueKg: result.endState.leanTissueKg,
      glycogenKg: result.endState.glycogenKg,
      extracellularFluidDeviationLiters:
        result.endState.extracellularFluidDeviationLiters,
      dynamicRmrKcalPerDay:
        result.calculations.expenditure.dynamicRmrKcalPerDay,
      tefKcalPerDay: result.calculations.expenditure.tefKcalPerDay,
      activityKcalPerDay: result.calculations.expenditure.calibratedActivityKcalPerDay,
      adaptiveThermogenesisKcalPerDay:
        result.endState.adaptiveThermogenesisKcalPerDay,
      energyIntakeKcal: simulationDays[index].input.caloriesKcal ?? null,
      energyExpenditureKcal:
        result.calculations.expenditure.personalizedTdeeKcalPerDay,
      energyBalanceKcal: result.calculations.energyBalanceKcal,
      deltaFatKg: result.calculations.tissueEnergy.deltaFatMassKg,
      deltaLeanTissueKg: result.calculations.tissueEnergy.deltaLeanTissueKg,
      deltaGlycogenKg: result.calculations.glycogenTransition.deltaGlycogenKg,
      filteredWeightKg: result.calculations.filteredObservedWeightKg,
      weightFilterVarianceKg2: result.endState.weightFilterState.varianceKg2,
    };
  });
  return {
    calibration,
    calibrationNutritionDiagnostics: {
      observedNutritionDays: input.days.filter(({ sourceQuality }) => (
        sourceQuality.nutrition.source === "observed"
      )).length,
      imputedNutritionDays: input.days.filter(({ sourceQuality }) => (
        sourceQuality.nutrition.source === "imputed-local"
        || sourceQuality.nutrition.source === "imputed-fallback"
      )).length,
      missingNutritionDays: input.days.filter(({ sourceQuality }) => (
        sourceQuality.nutrition.source === "missing"
      )).length,
      calibrationEligibleObservedDays: calibrationEligibleDays.length,
      calibrationExcludedDependentDays: input.days.length - calibrationEligibleDays.length,
      firstImputedNutritionDate: input.days.find(({ sourceQuality }) => (
        sourceQuality.nutrition.source === "imputed-local"
        || sourceQuality.nutrition.source === "imputed-fallback"
      ))?.input.date ?? null,
    },
    calibrationInputFingerprint,
    replayMode: useSuffix ? "suffix" : "full",
    dailyStates,
    latestModeledDate: dailyStates.findLast(({ status }) => status === "complete")?.date ?? null,
    unknownIntervals: continuity.unknownIntervals,
    continuityStatus: continuity.unknownIntervals.some((interval) => interval.recoveryRequired)
      ? "awaiting-recovery"
      : "resolved",
  };
}
