import type { CalibrationDay } from "@/model/personalization-calibration";
import {
  calibratePersonalizationV2,
  type PersonalizationCalibrationResultV2,
} from "@/model/personalization-calibration-v2";
import { missingPhysiologicalTransitionFields, simulateDays } from "@/model/physiological-simulator";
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
import { bridgeScaleFitGaps } from "./scale-fit-gap-bridge";
import { uncalibratedOffsetKcalPerDay } from "./uncalibrated-offset";
import { analyzeStateContinuityThroughInBody } from "./unknown-intervals";

export type EpisodeCalculation = {
  calibration: PersonalizationCalibrationResultV2;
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
  /** InBody reports the simulator could not apply; they were dropped from the replay. */
  rejectedInBodyAnchors: RejectedInBodyStateAnchor[];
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
export type RejectedInBodyStateAnchor = { anchor: InBodyStateAnchor; reason: string };

/** A report that stands on a day without simulated flows; its state carries glycogen from an earlier day. */
export type AnchorOnlyState = {
  date: string;
  anchor: InBodyStateAnchor;
  state: PhysiologicalSimulatorState;
  glycogenCarriedFrom: string | null;
};

/**
 * Runs the simulator in segments split at InBody dates. On each anchor date the
 * complete end state is replaced by the report-anchored state, and later days
 * continue from it. A report on a day without simulated flows is applied to the
 * carried state between the surrounding days, with glycogen carried over.
 * Days without an anchor follow the unchanged simulator.
 */
export function simulateWithInBodyAnchors(input: {
  initialState: PhysiologicalSimulatorState;
  parameters: PhysiologicalSimulatorParameters;
  days: readonly PhysiologicalDailyInput[];
  options: PhysiologicalSimulatorOptions;
  personalization?: ExpenditurePersonalization;
  anchors: readonly InBodyStateAnchor[];
  /** Dates of reports that stand on days without simulated flows. */
  anchorOnlyDates?: ReadonlySet<string>;
}): {
  results: SimulationDayResult[];
  anchoredDates: Map<string, InBodyStateAnchor>;
  /** Anchors that cannot be applied safely; the replay continues without them. */
  rejectedAnchors: RejectedInBodyStateAnchor[];
  anchorOnlyStates: AnchorOnlyState[];
} {
  const anchorByDate = new Map(input.anchors.map((anchor) => [anchor.measuredOn, anchor] as const));
  const anchorOnlyList = [...(input.anchorOnlyDates ?? [])].filter((date) => anchorByDate.has(date)).sort();
  const results: SimulationDayResult[] = [];
  const anchoredDates = new Map<string, InBodyStateAnchor>();
  const rejectedAnchors: RejectedInBodyStateAnchor[] = [];
  const anchorOnlyStates: AnchorOnlyState[] = [];
  const simulateSegment = (initialState: PhysiologicalSimulatorState, days: readonly PhysiologicalDailyInput[]) =>
    simulateDays({
      initialState,
      parameters: input.parameters,
      days,
      options: input.options,
      personalization: input.personalization,
    });
  let state = input.initialState;
  // The day whose end-of-day glycogen the current state carries; null before the first simulated day.
  let glycogenSourceDate: string | null = null;
  let anchorOnlyCursor = 0;
  const applyAnchorOnlyBefore = (bound: string | null) => {
    while (anchorOnlyCursor < anchorOnlyList.length && (bound === null || anchorOnlyList[anchorOnlyCursor] < bound)) {
      const date = anchorOnlyList[anchorOnlyCursor];
      anchorOnlyCursor += 1;
      const anchor = anchorByDate.get(date);
      if (anchor === undefined) continue;
      try {
        state = applyInBodyStateAnchor(state, anchor);
      } catch (error) {
        if (!(error instanceof InBodyStateAnchorError)) throw error;
        rejectedAnchors.push({ anchor, reason: error.message });
        continue;
      }
      anchoredDates.set(date, anchor);
      anchorOnlyStates.push({ date, anchor, state, glycogenCarriedFrom: glycogenSourceDate });
    }
  };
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
      glycogenSourceDate = last.date;
      segmentStart = index;
    }
    if (jumpsGap || index === 0) applyAnchorOnlyBefore(input.days[index].date);
    const anchor = anchorByDate.get(input.days[index].date);
    if (anchor === undefined) continue;
    const segment = simulateSegment(state, input.days.slice(segmentStart, index + 1));
    const last = segment.at(-1);
    let anchoredState: PhysiologicalSimulatorState;
    try {
      if (last === undefined || last.status !== "complete") {
        throw new InBodyStateAnchorError(`InBody ${anchor.measuredOn} falls on an incomplete model day`);
      }
      anchoredState = applyInBodyStateAnchor(last.endState, anchor);
    } catch (error) {
      // One unusable report must not fail every later replay. Skip it: the
      // unanchored segment continues from the carried state, and the rejection is returned.
      if (!(error instanceof InBodyStateAnchorError)) throw error;
      rejectedAnchors.push({ anchor, reason: error.message });
      continue;
    }
    results.push(...segment);
    results[results.length - 1] = {
      ...last,
      endState: anchoredState,
      calculations: { ...last.calculations, endWeightKg: anchor.weightKg },
    };
    anchoredDates.set(anchor.measuredOn, anchor);
    state = anchoredState;
    glycogenSourceDate = input.days[index].date;
    segmentStart = index + 1;
  }
  if (segmentStart < input.days.length) {
    const tail = simulateSegment(state, input.days.slice(segmentStart));
    results.push(...tail);
    const last = tail.at(-1);
    if (last !== undefined && last.status === "complete") {
      state = last.endState;
      glycogenSourceDate = last.date;
    }
  }
  // Reports dated after the last simulated day stand on the carried end state.
  applyAnchorOnlyBefore(null);
  return { results, anchoredDates, rejectedAnchors, anchorOnlyStates };
}

/**
 * Replays with the usable InBody reports only. A report the simulator rejects is
 * dropped and the replay runs again, so unknown-day continuity never closes a gap
 * on an anchor that was not applied. Each pass drops at least one report, so the loop ends.
 * Unrecorded stretches are filled here (v8 on), so every replay of saved states sees the same days.
 */
export function calculateEpisodeHistory(input: Parameters<typeof calculateEpisodeHistoryOnce>[0]): EpisodeCalculation {
  const days = bridgeScaleFitGaps(input.days, input.episode);
  let anchors = input.inBodyAnchors ?? [];
  const rejected: RejectedInBodyStateAnchor[] = [];
  for (;;) {
    const calculation = calculateEpisodeHistoryOnce({ ...input, days, inBodyAnchors: anchors });
    if (calculation.rejectedInBodyAnchors.length === 0) {
      return { ...calculation, rejectedInBodyAnchors: rejected };
    }
    rejected.push(...calculation.rejectedInBodyAnchors);
    const rejectedDates = new Set(calculation.rejectedInBodyAnchors.map(({ anchor }) => anchor.measuredOn));
    anchors = anchors.filter((anchor) => !rejectedDates.has(anchor.measuredOn));
  }
}

/** Runs robust calibration, then one coherent retrospective personalized pass. */
function calculateEpisodeHistoryOnce(input: {
  episode: Pick<PersistedEpisode, "ecfPolicy" | "initialState" | "simulatorParameters" | "personalOffsetKcalPerDay" | "modelVersion">
    & Partial<Pick<PersistedEpisode, "initialPersonalOffsetKcalPerDay" | "initializationDiagnostics">>;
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
  // Calibration uses every day with complete inputs, on both sides of an unknown
  // interval. It restarts the weight level after the interval, so the unknown
  // days contribute nothing and no nutrition is invented for them. Days filled or
  // fitted to the scale are estimates, so they teach the calibration nothing either.
  const hasCompleteInputs = (day: BuiltSimulationDay) => (
    missingPhysiologicalTransitionFields(day.input, input.episode.ecfPolicy).length === 0
  );
  const calibrationEligibleDays = input.days.filter((day) => (
    hasCompleteInputs(day) && day.sourceQuality.scaleFitGap === undefined
  ));
  const calibrationEligible = new Set(calibrationEligibleDays);
  const calibrationAnchorOnlyDates = new Set(
    input.days.filter((day) => !calibrationEligible.has(day)).map((day) => day.input.date),
  );
  const estimatedDays = input.days.filter((day) => day.sourceQuality.scaleFitGap !== undefined);
  const history = calibrationHistory(calibrationEligibleDays);
  const calibrationDefaultOffset = uncalibratedOffsetKcalPerDay(input.episode);
  const calibration = calibratePersonalizationV2({
    replay: (parameters) => simulateWithInBodyAnchors({
      initialState: input.episode.initialState,
      parameters: input.episode.simulatorParameters,
      days: calibrationEligibleDays.map(({ input: day }) => day),
      options: { ecfPolicy: input.episode.ecfPolicy },
      personalization: parameters,
      anchors: inBodyAnchors,
      anchorOnlyDates: calibrationAnchorOnlyDates,
    }).results.map((result, index) => {
      if (result.status !== "complete") throw new Error(`calibration day ${result.date} is incomplete`);
      return {
        date: result.date,
        measuredWeightKg: calibrationEligibleDays[index].input.measuredWeightKg ?? null,
        weightChangeKg: result.calculations.predictedPhysiologicalWeightKg - result.calculations.startWeightKg,
        activityKcalPerDay: result.calculations.expenditure.activityKcalPerDay!,
      };
    }),
    weightFilter: input.episode.simulatorParameters.weightFilter,
    defaultParameters: { personalOffsetKcalPerDay: calibrationDefaultOffset, activityCalibration: 1 },
  });
  const calibrationInputFingerprint = stableSha256(JSON.stringify({
    compatibilityRevision: "episode-calibration-input-v2",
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
    // Estimated days are replayed but not calibrated on; a new estimate must not reuse a stored suffix.
    ...(estimatedDays.length === 0 ? {} : { estimatedDays: calibrationHistory(estimatedDays) }),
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
    && continuity.resolvedDays.some(({ input: day }) => day.date === input.resume!.predecessorDate)
    // A report-only day at or after the predecessor is not in the stored prefix, so replay in full.
    && !continuity.anchorOnlyDays.some(({ input: day }) => day.date >= input.resume!.predecessorDate);
  const simulationDays = useSuffix ? suffixDays : continuity.resolvedDays;
  const { results, anchoredDates, rejectedAnchors, anchorOnlyStates } = simulateWithInBodyAnchors({
    initialState: useSuffix ? input.resume!.predecessorState : input.episode.initialState,
    parameters: input.episode.simulatorParameters,
    days: simulationDays.map(({ input: day }) => day),
    options: { ecfPolicy: input.episode.ecfPolicy },
    personalization: calibration.parameters,
    anchors: inBodyAnchors,
    anchorOnlyDates: new Set(continuity.anchorOnlyDays.map(({ input: day }) => day.date)),
  });
  const anchorOnlyRows = anchorOnlyStates.map(({ date, anchor, state, glycogenCarriedFrom }): DailyModelStateWrite => {
    const day = continuity.anchorOnlyDays.find(({ input: candidate }) => candidate.date === date);
    if (day === undefined) throw new Error(`report-only day ${date} is missing from continuity`);
    const sourceQuality: ModelDaySourceQuality = {
      ...day.sourceQuality,
      inBodyAnchor: {
        measurementId: anchor.measurementId,
        measuredOn: anchor.measuredOn,
        deviceModel: anchor.deviceModel,
        extracellularWaterAnchored: anchor.extracellularWaterL !== null,
        glycogenCarriedFrom,
      },
    };
    return {
      date,
      status: "incomplete",
      dataQuality: "incomplete",
      nutrition: day.sourceQuality.nutrition,
      sourceQuality,
      missingFields: missingPhysiologicalTransitionFields(day.input, input.episode.ecfPolicy),
      modelVersion: input.episode.modelVersion,
      startWeightKg: null,
      endWeightKg: anchor.weightKg,
      fatMassKg: state.fatMassKg,
      leanTissueKg: state.leanTissueKg,
      glycogenKg: state.glycogenKg,
      extracellularFluidDeviationLiters: state.extracellularFluidDeviationLiters,
      dynamicRmrKcalPerDay: null,
      tefKcalPerDay: null,
      activityKcalPerDay: null,
      adaptiveThermogenesisKcalPerDay: null,
      energyIntakeKcal: null,
      energyExpenditureKcal: null,
      energyBalanceKcal: null,
      deltaFatKg: null,
      deltaLeanTissueKg: null,
      deltaGlycogenKg: null,
      filteredWeightKg: null,
      weightFilterVarianceKg2: null,
    };
  });
  const dailyStates = [
    ...results.map((result, index): DailyModelStateWrite => {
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
      dataQuality: nutrition.dependency === "observed" && sourceQuality.activityGap === undefined
        && sourceQuality.scaleFitGap === undefined ? "observed" : "estimated",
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
    }),
    ...anchorOnlyRows,
  ].sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
  return {
    calibration,
    rejectedInBodyAnchors: rejectedAnchors,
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
